/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import { remoteJson, type RemoteClient } from '../../../../../teenva-agent/src/remote.ts';
import { CODE_INDEX_WIRE_VERSION, parseArchitectureSummary, toWireFile, type CodeIndexHit, type RemoteArchitectureSummary, type CodeIndexStore, type CodeIndexUpsertResult } from '../../../../../teenva-agent/src/index.ts';
import {
	CircuitBreaker,
	isMirrorInSync,
	mergeRemoteHits,
	parseRemoteQueryResponse,
	remoteAugmentEnabled,
	resolveRemoteBudgetMs,
	runWithBudget,
	type ParsedRemoteQuery,
	type RemoteClassification,
	type RemoteOutcome,
	type RemoteStepStats,
} from '../../../../../teenva-agent/src/code-index/remote-routing.ts';
import { contextUsageReportEnabled, type ContextUsageUsage } from '../../../../../teenva-agent/src/code-index/context-usage.ts';
import { reportContextUsage } from '../../../../../teenva-agent/src/code-index/context-usage-report.ts';
import { teenvaRemoteRerankMs } from './teenvaSettings';

const DEFAULT_CHAT_COMPLETIONS_URL = 'https://ai-api.teenvaai.in/api/v1/chat/completions';
const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';
const BATCH = 40;
const FLUSH_MS = 2_500;

const pending = new Map<string, CodeIndexUpsertResult>();
const pendingDeletes = new Set<string>();
const MANIFEST_PAGE = 2_000;
const DELETE_BATCH = 500;
const MAX_RETRY_MS = 300_000;
let retryMs = FLUSH_MS;
/** True after an upload or delete attempt failed and until one succeeds. A mirror in that state is not trusted for reads. */
let lastFlushFailed = false;
/** The workspace the last manifest reconcile ran for and whether it reached the server. */
let reconciled: { root: string; reachable: boolean } | undefined;
let rootForPending: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let flushing = false;
let settledListener: ((root: string) => void) | undefined;
let settledTimer: ReturnType<typeof setTimeout> | undefined;
/** How long the mirror must stay quiet before it counts as settled and the architecture summary is requested. */
const SETTLE_MS = 20_000;
/** The summary call waits on a model. Give it more than a normal request, but never forever. */
const SUMMARY_TIMEOUT_MS = 170_000;

/** Queue changed local index rows for idle backend upsert. Never blocks the agent loop. */
export function queueCodeIndexSync(root: string, results: readonly CodeIndexUpsertResult[]): void {
	if (results.length === 0) {
		return;
	}
	if (rootForPending && rootForPending !== root) {
		pending.clear();
	}
	rootForPending = root;
	for (const result of results) {
		if (!result.changed) {
			continue;
		}
		pendingDeletes.delete(result.path);
		pending.set(result.path, result);
	}
	scheduleFlush(retryMs);
}

/** Queue paths removed locally (deleted, renamed away, newly ignored or generated) so the mirror drops them too. */
export function queueCodeIndexDelete(root: string, paths: readonly string[]): void {
	if (paths.length === 0) {
		return;
	}
	if (rootForPending && rootForPending !== root) {
		pending.clear();
		pendingDeletes.clear();
	}
	rootForPending = root;
	for (const filePath of paths) {
		pending.delete(filePath);
		pendingDeletes.add(filePath);
	}
	scheduleFlush(retryMs);
}

/** The commit the working tree is on, read from `.git/HEAD` without running git. Empty when there is no repository. */
export async function currentRevision(root: string): Promise<string> {
	try {
		const { readFile } = await import('node:fs/promises');
		const head = (await readFile(path.join(root, '.git', 'HEAD'), 'utf8')).trim();
		if (!head.startsWith('ref:')) {
			return /^[0-9a-f]{7,64}$/i.test(head) ? head.slice(0, 64) : '';
		}
		const ref = head.slice(4).trim();
		try {
			return (await readFile(path.join(root, '.git', ref), 'utf8')).trim().slice(0, 64);
		} catch {
			const packed = await readFile(path.join(root, '.git', 'packed-refs'), 'utf8');
			const line = packed.split('\n').find(entry => entry.endsWith(` ${ref}`));
			return line ? line.split(' ')[0].slice(0, 64) : '';
		}
	} catch {
		return '';
	}
}

export async function flushCodeIndexSync(): Promise<void> {
	if (flushing || (pending.size === 0 && pendingDeletes.size === 0) || !rootForPending) {
		return;
	}
	flushing = true;
	let failed = false;
	const root = rootForPending;
	const batch = [...pending.values()].slice(0, BATCH);
	for (const item of batch) {
		pending.delete(item.path);
	}
	const deletes = [...pendingDeletes].slice(0, DELETE_BATCH);
	for (const item of deletes) {
		pendingDeletes.delete(item);
	}
	try {
		const remote = await resolveRemote();
		if (!remote) {
			throw new Error('no remote');
		}
		const repoId = repoIdFor(root);
		if (deletes.length > 0) {
			const response = await remoteJson(remote, '/agent-tools/code-index/delete', { repo_id: repoId, paths: deletes });
			if (response.status < 200 || response.status >= 300) {
				throw new Error(`delete ${response.status}`);
			}
		}
		if (batch.length === 0) {
			return;
		}
		const revision = await currentRevision(root);
		const response = await remoteJson(remote, '/agent-tools/code-index/upsert', {
			repo_id: repoId,
			repo_name: path.basename(root),
			schema_version: CODE_INDEX_WIRE_VERSION,
			...(revision ? { revision } : {}),
			files: batch.map(toWireFile),
		});
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`upsert ${response.status}`);
		}
	} catch {
		// Idle sync must not surface errors into chat. The work goes back in the queue for a later flush.
		failed = true;
		for (const item of batch) {
			if (!pending.has(item.path)) {
				pending.set(item.path, item);
			}
		}
		for (const item of deletes) {
			pendingDeletes.add(item);
		}
	} finally {
		flushing = false;
		lastFlushFailed = failed;
		// A failing mirror (signed out, offline, server down) is retried with growing delays, not every few seconds.
		retryMs = failed ? Math.min(retryMs * 2, MAX_RETRY_MS) : FLUSH_MS;
		if (pending.size > 0 || pendingDeletes.size > 0) {
			scheduleFlush(failed ? retryMs : FLUSH_MS);
		} else if (!failed) {
			scheduleSettled(root);
		}
	}
}

/** Called once the mirror has been quiet for a while, so the backend's facts match the local index. */
export function setMirrorSettledListener(listener: ((root: string) => void) | undefined): void {
	settledListener = listener;
}

/** Ask for the settled callback after the usual quiet period. Each call restarts the wait. */
export function scheduleSettled(root: string): void {
	if (settledTimer) {
		clearTimeout(settledTimer);
	}
	settledTimer = setTimeout(() => {
		settledTimer = undefined;
		if (pending.size === 0 && pendingDeletes.size === 0 && !flushing) {
			settledListener?.(root);
		}
	}, SETTLE_MS);
}

/**
 * The backend's LLM-written architecture summary. It costs one model call when the repository's facts changed and
 * nothing when they did not. Undefined when signed out, offline, or the server could not write one.
 */
export async function fetchArchitectureSummaryRemote(root: string): Promise<RemoteArchitectureSummary | undefined> {
	try {
		const remote = await resolveRemote();
		if (!remote) {
			return undefined;
		}
		const response = await remoteJson(
			{ ...remote, fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS) }) },
			'/agent-tools/code-index/architecture',
			{ repo_id: repoIdFor(root), summarize: true },
		);
		if (response.status < 200 || response.status >= 300) {
			return undefined;
		}
		return parseArchitectureSummary(response.text);
	} catch {
		return undefined;
	}
}

function scheduleFlush(delayMs: number): void {
	if (timer) {
		clearTimeout(timer);
	}
	timer = setTimeout(() => {
		timer = undefined;
		void flushCodeIndexSync();
	}, delayMs);
}

export interface CodeIndexReconcileResult {
	/** Local files missing from the mirror or with a different hash. */
	queued: number;
	/** Mirror files that no longer exist locally. */
	removed: number;
	/** False when the mirror could not be reached. */
	reachable: boolean;
}

/**
 * Resume or repair a partial mirror: page the backend manifest, diff it against the local hashes, and queue only the
 * files that differ. Files the mirror has but the local index lacks are deleted.
 */
export async function reconcileCodeIndex(root: string, store: CodeIndexStore): Promise<CodeIndexReconcileResult> {
	const result = await reconcileCodeIndexInner(root, store);
	reconciled = { root, reachable: result.reachable };
	return result;
}

async function reconcileCodeIndexInner(root: string, store: CodeIndexStore): Promise<CodeIndexReconcileResult> {
	const remote = await resolveRemote();
	if (!remote) {
		return { queued: 0, removed: 0, reachable: false };
	}
	const repoId = repoIdFor(root);
	const remoteHashes = new Map<string, string>();
	try {
		for (let offset = 0, page = 0; page < 200; page++) {
			const response = await remoteJson(remote, '/agent-tools/code-index/manifest', { repo_id: repoId, limit: MANIFEST_PAGE, offset });
			if (response.status < 200 || response.status >= 300) {
				return { queued: 0, removed: 0, reachable: false };
			}
			const parsed = JSON.parse(response.text) as { files?: Array<{ path: string; content_hash: string }>; next_offset?: number | null };
			for (const file of parsed.files ?? []) {
				remoteHashes.set(file.path, file.content_hash);
			}
			if (parsed.next_offset === null || parsed.next_offset === undefined) {
				break;
			}
			offset = parsed.next_offset;
		}
	} catch {
		return { queued: 0, removed: 0, reachable: false };
	}
	const local = store.fileHashes();
	const toSend: CodeIndexUpsertResult[] = [];
	for (const [filePath, hash] of local) {
		if (remoteHashes.get(filePath) !== hash) {
			const exported = store.exportFile(filePath);
			if (exported) {
				toSend.push(exported);
			}
		}
	}
	const stale = [...remoteHashes.keys()].filter(filePath => !local.has(filePath));
	queueCodeIndexSync(root, toSend);
	queueCodeIndexDelete(root, stale);
	return { queued: toSend.length, removed: stale.length, reachable: true };
}

/** Store the repo map on the backend so the web UI and cloud agents can reuse it without scanning the repository. */
export async function storeRepoMapRemote(root: string, map: string): Promise<boolean> {
	try {
		const remote = await resolveRemote();
		if (!remote || !map) {
			return false;
		}
		const response = await remoteJson(remote, '/agent-tools/code-index/repo-map', { repo_id: repoIdFor(root), map: map.slice(0, 190_000) });
		return response.status >= 200 && response.status < 300;
	} catch {
		return false;
	}
}

const rerankBreaker = new CircuitBreaker();
const queryBreaker = new CircuitBreaker();
let capabilities: Record<string, unknown> | undefined;
let lastClassification: RemoteClassification | undefined;

/** The latency budget for backend retrieval help in milliseconds. 0 means local only. */
export function remoteBudgetMs(): number {
	return resolveRemoteBudgetMs({ setting: teenvaRemoteRerankMs() });
}

/** What the server said it can do (`capabilities` in a query reply), or undefined for older servers. */
export function remoteCapabilities(): Record<string, unknown> | undefined {
	return capabilities;
}

/** The server's last query classification, when it sends one. */
export function lastRemoteClassification(): RemoteClassification | undefined {
	return lastClassification;
}

/** Whether the backend mirror matches the local index, so its results can be trusted next to local ones. */
export function mirrorInSync(root: string): boolean {
	return isMirrorInSync({
		root,
		pendingRoot: rootForPending,
		pendingFiles: pending.size,
		pendingDeletes: pendingDeletes.size,
		flushing,
		lastFlushFailed,
		reconciledRoot: reconciled?.root,
		reconcileReachable: reconciled?.reachable ?? false,
	});
}

/** The most recent backend steps, for the retrieval metrics line. Cleared by `takeRemoteStats`. */
let recentStats: { rerank?: RemoteStepStats; augment?: RemoteStepStats & { remoteHits?: number; remoteOnly?: number } } = {};

export function takeRemoteStats(): typeof recentStats {
	const stats = recentStats;
	recentStats = {};
	return stats;
}

/** A client whose requests are cut off by `signal`. */
function withSignal(remote: RemoteClient, signal: AbortSignal): RemoteClient {
	const base = remote.fetchImpl ?? fetch;
	return { ...remote, fetchImpl: (url, init) => base(url, { ...init, signal }) };
}

function hitKey(hit: { path: string; startLine: number; symbol: string }): string {
	return `${hit.path}:${hit.startLine}:${hit.symbol}`;
}

/**
 * CrossEncoder / lexical rerank via teenva-web. On by default for a signed-in user, within a hard latency budget
 * (`teenva.agent.remoteRerankMs`, default 700 ms; 0 or `TEENVA_CODER_REMOTE_RERANK=0` turns it off). Returns
 * undefined, meaning "keep the local order", when signed out, over budget, failing, or after 3 failures in a row
 * (then it stays quiet for 5 minutes). Never throws.
 */
export async function rerankCodeIndexRemote(
	root: string,
	query: string,
	hits: readonly CodeIndexHit[],
	limit = 12,
	budgetMs?: number,
): Promise<CodeIndexHit[] | undefined> {
	const started = Date.now();
	const record = (outcome: RemoteOutcome, used = false): undefined => {
		recentStats.rerank = { used, ms: Date.now() - started, outcome };
		return undefined;
	};
	try {
		const budget = budgetMs ?? remoteBudgetMs();
		if (budget <= 0) {
			return record('disabled');
		}
		if (hits.length === 0) {
			return undefined;
		}
		if (!rerankBreaker.canAttempt()) {
			return record('breaker-open');
		}
		const run = await runWithBudget(budget, async signal => {
			const remote = await resolveRemote();
			if (!remote) {
				return undefined;
			}
			return remoteJson(withSignal(remote, signal), '/agent-tools/code-index/rerank', {
				query,
				limit,
				hits: hits.map(hit => ({
					path: hit.path,
					symbol: hit.symbol,
					start_line: hit.startLine,
					text: hit.text,
					lane: hit.lane,
					score: hit.score,
				})),
			});
		});
		if (run.timedOut) {
			rerankBreaker.recordFailure();
			return record('timeout');
		}
		if (!run.ok) {
			rerankBreaker.recordFailure();
			return record('error');
		}
		const response = run.value;
		if (!response) {
			return record('signed-out');
		}
		if (response.status < 200 || response.status >= 300) {
			rerankBreaker.recordFailure();
			return record('error');
		}
		const parsed = parseRemoteQueryResponse(response.text);
		if (!parsed) {
			rerankBreaker.recordFailure();
			return record('error');
		}
		rerankBreaker.recordSuccess();
		if (parsed.hits.length === 0) {
			return record('empty');
		}
		// Keep the local text, end line and reason for hits we sent; the server only decides the order.
		const local = new Map(hits.map(hit => [hitKey(hit), hit] as const));
		const reordered = parsed.hits.map(hit => {
			const ours = local.get(hitKey(hit));
			return ours ? { ...ours, score: hit.score || ours.score } : hit;
		});
		recentStats.rerank = { used: true, ms: Date.now() - started, outcome: 'ok' };
		return reordered;
	} catch {
		return record('error');
	}
}

export interface RemoteQueryOptions {
	limit?: number;
	/** Workspace-relative paths the user has open or edited this session. */
	activePaths?: readonly string[];
	/** Override the budget (tests). */
	budgetMs?: number;
	/** Ask the server to add parents and related files. Default true. */
	expand?: boolean;
	/** Query vector from the local embedding model. */
	queryVector?: number[];
	/** Embedder id that produced `queryVector`. */
	embedder?: string;
}

export interface RemoteQueryOutcome {
	status: RemoteOutcome;
	hits: CodeIndexHit[];
	latencyMs: number;
	classification?: RemoteClassification;
	lanesUsed?: string[];
	tookMs?: number;
	queryId?: string;
}

/**
 * Start the backend query now so it runs beside the local query. Always resolves within the budget and never rejects.
 * Resolves with no hits when the mirror is not in sync, the user is signed out, the budget is 0, the breaker is
 * open, or the call failed.
 */
export async function startRemoteQuery(root: string, query: string, options: RemoteQueryOptions = {}): Promise<RemoteQueryOutcome> {
	const started = Date.now();
	const done = (status: RemoteOutcome, extra: Partial<RemoteQueryOutcome> = {}): RemoteQueryOutcome => ({
		status,
		hits: [],
		latencyMs: Date.now() - started,
		...extra,
	});
	try {
		const budget = options.budgetMs ?? remoteBudgetMs();
		if (budget <= 0 || !remoteAugmentEnabled()) {
			return done('disabled');
		}
		if (!mirrorInSync(root)) {
			return done('not-synced');
		}
		if (!queryBreaker.canAttempt()) {
			return done('breaker-open');
		}
		const limit = options.limit ?? 12;
		const run = await runWithBudget(budget, async signal => {
			const remote = await resolveRemote();
			if (!remote) {
				return undefined;
			}
			return remoteJson(withSignal(remote, signal), '/agent-tools/code-index/query', {
				repo_id: repoIdFor(root),
				query,
				limit,
				expand: options.expand ?? true,
				context_tokens: 0,
				...(options.activePaths && options.activePaths.length > 0 ? { active_paths: options.activePaths.slice(0, 20) } : {}),
				...(options.embedder ? { embedder: options.embedder } : {}),
				...(options.queryVector && options.queryVector.length > 0 ? { query_vector: options.queryVector } : {}),
			});
		});
		if (run.timedOut) {
			queryBreaker.recordFailure();
			return done('timeout');
		}
		if (!run.ok) {
			queryBreaker.recordFailure();
			return done('error');
		}
		const response = run.value;
		if (!response) {
			return done('signed-out');
		}
		if (response.status < 200 || response.status >= 300) {
			queryBreaker.recordFailure();
			return done('error');
		}
		const parsed: ParsedRemoteQuery | undefined = parseRemoteQueryResponse(response.text);
		if (!parsed) {
			queryBreaker.recordFailure();
			return done('error');
		}
		queryBreaker.recordSuccess();
		if (parsed.capabilities) {
			capabilities = parsed.capabilities;
		}
		if (parsed.classification) {
			lastClassification = parsed.classification;
		}
		return done(parsed.hits.length > 0 ? 'ok' : 'empty', {
			hits: parsed.hits,
			classification: parsed.classification,
			lanesUsed: parsed.lanesUsed,
			tookMs: parsed.tookMs,
			queryId: parsed.queryId,
		});
	} catch {
		return done('error');
	}
}

export interface AugmentOptions extends RemoteQueryOptions {
	/** A query started earlier with `startRemoteQuery` so it ran in parallel with the local query. */
	pending?: Promise<RemoteQueryOutcome>;
	/** Text for a server hit that has none, looked up in the local index. */
	fillText?: (hit: CodeIndexHit) => string | undefined;
}

export interface AugmentResult {
	hits: CodeIndexHit[];
	/** True when the server contributed at least one hit to `hits`. */
	used: boolean;
	status: RemoteOutcome;
	latencyMs: number;
	remoteHits: number;
	remoteOnly: number;
	classification?: RemoteClassification;
	/** Server query id, when the server sent one. */
	queryId?: string;
}

/**
 * Merge the server's answer into the local hits (RRF, local text wins, server-only hits get their text from the local
 * index). With `options.pending` the call was already running beside the local query, so this only waits out what is
 * left of the budget. Local hits come back unchanged whenever the server is unavailable, slow, out of sync or empty.
 */
export async function augmentWithRemote(
	root: string,
	query: string,
	localHits: readonly CodeIndexHit[],
	options: AugmentOptions = {},
): Promise<AugmentResult> {
	const limit = options.limit ?? Math.max(localHits.length, 12);
	try {
		const outcome = await (options.pending ?? startRemoteQuery(root, query, options));
		if (outcome.hits.length === 0) {
			recentStats.augment = { used: false, ms: outcome.latencyMs, outcome: outcome.status, remoteHits: 0, remoteOnly: 0 };
			return { hits: [...localHits], used: false, status: outcome.status, latencyMs: outcome.latencyMs, remoteHits: 0, remoteOnly: 0, classification: outcome.classification };
		}
		const merged = mergeRemoteHits(localHits, outcome.hits, { limit, fillText: options.fillText });
		const used = merged.remoteOnly > 0 || merged.shared > 0;
		recentStats.augment = { used, ms: outcome.latencyMs, outcome: outcome.status, remoteHits: outcome.hits.length, remoteOnly: merged.remoteOnly };
		return {
			hits: merged.hits,
			used,
			status: outcome.status,
			latencyMs: outcome.latencyMs,
			remoteHits: outcome.hits.length,
			remoteOnly: merged.remoteOnly,
			classification: outcome.classification,
			queryId: outcome.queryId,
		};
	} catch {
		return { hits: [...localHits], used: false, status: 'error', latencyMs: 0, remoteHits: 0, remoteOnly: 0 };
	}
}

/** Query the backend mirror when the local index is empty. Cut off after 3 seconds. */
export async function queryCodeIndexRemote(root: string, query: string): Promise<string | undefined> {
	try {
		const run = await runWithBudget(3_000, async signal => {
			const remote = await resolveRemote();
			if (!remote) {
				return undefined;
			}
			const index = await import('./workspaceSearchIndex').then(mod => mod.ensureWorkspaceCodeIndex(root)).catch(() => undefined);
			const queryVector = index ? await index.queryVector(query, 700) : undefined;
			return remoteJson(withSignal(remote, signal), '/agent-tools/code-index/query', {
				repo_id: repoIdFor(root),
				query,
				limit: 12,
				embedder: 'scavenge-270m-v2',
				...(queryVector ? { query_vector: queryVector } : {}),
			});
		});
		const response = run.ok ? run.value : undefined;
		if (!response || response.status < 200 || response.status >= 300) {
			return undefined;
		}
		const parsed = parseRemoteQueryResponse(response.text);
		if (!parsed || parsed.hits.length === 0) {
			return undefined;
		}
		const note = parsed.note ?? 'Search: remote.';
		return `${note}\n${parsed.hits.map(hit => `${hit.path}:${hit.startLine}: [${hit.lane}] ${hit.symbol}`).join('\n')}`;
	} catch {
		return undefined;
	}
}

/**
 * Tell the backend which files of its code-index query results the agent later read, edited or cited
 * (`POST /agent-tools/code-index/usage`). Fire-and-forget; does nothing unless `TEENVA_CONTEXT_USAGE_REPORT=1`.
 */
export async function reportContextUsageRemote(reports: readonly ContextUsageUsage[]): Promise<void> {
	try {
		if (!contextUsageReportEnabled() || reports.length === 0) {
			return;
		}
		await reportContextUsage(await resolveRemote(), reports);
	} catch {
		// Usage reporting is best effort.
	}
}

/** Reset the module state between unit tests. */
export function resetCodeIndexSyncForTests(): void {
	pending.clear();
	pendingDeletes.clear();
	rootForPending = undefined;
	flushing = false;
	lastFlushFailed = false;
	reconciled = undefined;
	retryMs = FLUSH_MS;
	recentStats = {};
	capabilities = undefined;
	lastClassification = undefined;
	rerankBreaker.reset();
	queryBreaker.reset();
	if (timer) {
		clearTimeout(timer);
		timer = undefined;
	}
	if (settledTimer) {
		clearTimeout(settledTimer);
		settledTimer = undefined;
	}
}

export function repoIdFor(root: string): string {
	const name = path.basename(root).toLowerCase() || 'workspace';
	return createHash('sha256').update(name).digest('hex').slice(0, 24);
}

export async function resolveRemote(): Promise<RemoteClient | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND);
	} catch {
		value = undefined;
	}
	const record = value && typeof value === 'object' ? value as { url?: unknown; apiKey?: unknown } : undefined;
	const url = typeof record?.url === 'string' && record.url ? record.url : DEFAULT_CHAT_COMPLETIONS_URL;
	const apiKey = typeof record?.apiKey === 'string' && record.apiKey ? record.apiKey : undefined;
	if (!apiKey) {
		return undefined;
	}
	return {
		baseUrl: url.replace(/\/chat\/completions\/?$/, ''),
		apiKey,
	};
}
