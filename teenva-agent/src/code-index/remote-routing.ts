/**
 * Pure helpers for using the Teenva backend as an optional extra on top of the local code index.
 *
 * Rule: the local tier is the floor. Nothing here may make an answer slower than the latency budget or worse than
 * the local result, so each piece is small and testable without a network:
 *  - `resolveRemoteBudgetMs`: the budget from env and setting; 0 means "off";
 *  - `CircuitBreaker`: stop calling a failing server for a while;
 *  - `runWithBudget`: run a call with an AbortSignal and a hard deadline, never throwing;
 *  - `isMirrorInSync`: whether the server's copy of the index can be trusted right now;
 *  - `parseRemoteQueryResponse` / `mergeRemoteHits`: read the server answer defensively and fuse it with local hits.
 */

import type { CodeIndexHit } from './store.ts';

export const DEFAULT_REMOTE_BUDGET_MS = 700;
export const MAX_REMOTE_BUDGET_MS = 5_000;

type Env = Record<string, string | undefined>;

const OFF = /^(0|false|off|no)$/i;
const ON = /^(1|true|on|yes)$/i;

/**
 * Milliseconds the backend may spend on one retrieval step, or 0 for "do not call it".
 * Order: `TEENVA_CODER_REMOTE_RERANK` off values win; `TEENVA_CODER_REMOTE_RERANK_MS`; the user setting
 * (`teenva.agent.remoteRerankMs`); the default of 700. An "on" env value forces the default when the setting is 0.
 */
export function resolveRemoteBudgetMs(input: { setting?: unknown; env?: Env } = {}): number {
	const env = input.env ?? (typeof process !== 'undefined' ? process.env : {});
	const flag = env.TEENVA_CODER_REMOTE_RERANK?.trim();
	if (flag && OFF.test(flag)) {
		return 0;
	}
	const envMs = parseMs(env.TEENVA_CODER_REMOTE_RERANK_MS);
	if (envMs !== undefined) {
		return envMs;
	}
	const setting = typeof input.setting === 'number' && Number.isFinite(input.setting) ? clampMs(input.setting) : undefined;
	if (setting !== undefined) {
		return setting === 0 && flag && ON.test(flag) ? DEFAULT_REMOTE_BUDGET_MS : setting;
	}
	return DEFAULT_REMOTE_BUDGET_MS;
}

/** Whether `TEENVA_CODER_REMOTE_AUGMENT` switches only the merge-with-server step off. */
export function remoteAugmentEnabled(env: Env = typeof process !== 'undefined' ? process.env : {}): boolean {
	const flag = env.TEENVA_CODER_REMOTE_AUGMENT?.trim();
	return !(flag && OFF.test(flag));
}

function parseMs(raw: string | undefined): number | undefined {
	if (raw === undefined || raw.trim() === '') {
		return undefined;
	}
	const value = Number(raw);
	return Number.isFinite(value) ? clampMs(value) : undefined;
}

function clampMs(value: number): number {
	if (!Number.isFinite(value) || value <= 0) {
		return 0;
	}
	return Math.min(MAX_REMOTE_BUDGET_MS, Math.floor(value));
}

export interface CircuitBreakerOptions {
	/** Consecutive failures that open the breaker. Default 3. */
	threshold?: number;
	/** How long it stays open. Default 5 minutes. */
	cooldownMs?: number;
	now?: () => number;
}

/**
 * After `threshold` consecutive failures (errors or timeouts) calls are skipped for `cooldownMs`. When the cooldown
 * ends one more failure re-opens it at once; one success closes it.
 */
export class CircuitBreaker {
	private readonly threshold: number;
	private readonly cooldownMs: number;
	private readonly now: () => number;
	private failures = 0;
	private openUntil = 0;

	constructor(options: CircuitBreakerOptions = {}) {
		this.threshold = options.threshold ?? 3;
		this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
		this.now = options.now ?? Date.now;
	}

	canAttempt(): boolean {
		return this.now() >= this.openUntil;
	}

	get isOpen(): boolean {
		return !this.canAttempt();
	}

	get consecutiveFailures(): number {
		return this.failures;
	}

	recordSuccess(): void {
		this.failures = 0;
		this.openUntil = 0;
	}

	recordFailure(): void {
		this.failures++;
		if (this.failures >= this.threshold) {
			this.openUntil = this.now() + this.cooldownMs;
		}
	}

	reset(): void {
		this.recordSuccess();
	}
}

const TIMED_OUT = Symbol('timed-out');

export interface BudgetResult<T> {
	ok: boolean;
	value?: T;
	timedOut: boolean;
	error?: unknown;
	latencyMs: number;
}

/**
 * Run `run` with an AbortSignal that fires after `budgetMs`, and stop waiting at that moment even if the callee
 * ignores the signal. Never throws.
 */
export async function runWithBudget<T>(
	budgetMs: number,
	run: (signal: AbortSignal) => Promise<T>,
	now: () => number = Date.now,
): Promise<BudgetResult<T>> {
	const started = now();
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<typeof TIMED_OUT>(resolve => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(TIMED_OUT);
		}, Math.max(1, budgetMs));
	});
	try {
		const call = run(controller.signal);
		// A late rejection after the deadline must not surface as an unhandled rejection.
		call.catch(() => undefined);
		const winner = await Promise.race([call, deadline]);
		if (winner === TIMED_OUT) {
			return { ok: false, timedOut: true, latencyMs: now() - started };
		}
		return { ok: true, value: winner as T, timedOut: false, latencyMs: now() - started };
	} catch (error) {
		const timedOut = controller.signal.aborted;
		return { ok: false, timedOut, error, latencyMs: now() - started };
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

export interface MirrorState {
	root: string;
	/** The root the queued work belongs to, when anything is queued. */
	pendingRoot?: string;
	pendingFiles: number;
	pendingDeletes: number;
	flushing: boolean;
	lastFlushFailed: boolean;
	/** The root the last manifest reconcile ran for. */
	reconciledRoot?: string;
	reconcileReachable: boolean;
}

/**
 * Whether the server's mirror matches the local index closely enough to trust its answer: a manifest reconcile for
 * this workspace reached the server, nothing is waiting to be uploaded or deleted, and the last upload worked.
 * A stale mirror could outrank fresher local results, so anything else means "use the local result only".
 */
export function isMirrorInSync(state: MirrorState): boolean {
	if (state.reconciledRoot !== state.root || !state.reconcileReachable) {
		return false;
	}
	if (state.lastFlushFailed || state.flushing) {
		return false;
	}
	if (state.pendingRoot !== undefined && state.pendingRoot !== state.root && (state.pendingFiles > 0 || state.pendingDeletes > 0)) {
		return false;
	}
	return state.pendingFiles === 0 && state.pendingDeletes === 0;
}

export interface RemoteClassification {
	class?: string;
	weights?: Record<string, number>;
}

export interface ParsedRemoteQuery {
	hits: CodeIndexHit[];
	note?: string;
	/** Present only on servers that classify queries. Absent on older ones. */
	classification?: RemoteClassification;
	/** Present only on servers that advertise capabilities (neural, rerank_model, context, classifier). */
	capabilities?: Record<string, unknown>;
	lanesUsed?: string[];
	tookMs?: number;
	/** Id of this query on the server (8.5.B1). Report context usage against it. Absent on older servers. */
	queryId?: string;
}

const LANES = new Set<CodeIndexHit['lane']>(['path', 'symbol', 'fts', 'hash', 'graph', 'ref', 'neural', 'parent', 'related']);

/** Read a `/code-index/query` body. Never throws; unknown or malformed fields are ignored. */
export function parseRemoteQueryResponse(text: string): ParsedRemoteQuery | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== 'object') {
		return undefined;
	}
	const body = parsed as Record<string, unknown>;
	const rows = Array.isArray(body.hits) ? body.hits : [];
	const hits: CodeIndexHit[] = [];
	for (const row of rows) {
		if (!row || typeof row !== 'object') {
			continue;
		}
		const item = row as Record<string, unknown>;
		const startLine = Number(item.start_line ?? item.startLine);
		if (typeof item.path !== 'string' || !item.path || !Number.isFinite(startLine)) {
			continue;
		}
		const lane = typeof item.lane === 'string' && LANES.has(item.lane as CodeIndexHit['lane']) ? item.lane as CodeIndexHit['lane'] : 'fts';
		const endLine = Number(item.end_line ?? item.endLine);
		hits.push({
			path: item.path,
			symbol: typeof item.symbol === 'string' ? item.symbol : '',
			startLine,
			text: typeof item.text === 'string' ? item.text : '',
			lane,
			score: typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : 0,
			...(Number.isFinite(endLine) && endLine > 0 ? { endLine } : {}),
			...(typeof item.reason === 'string' && item.reason ? { reason: item.reason } : {}),
		});
	}
	const result: ParsedRemoteQuery = { hits };
	if (typeof body.query_id === 'string' && body.query_id.length > 0 && body.query_id.length <= 64) {
		result.queryId = body.query_id;
	}
	if (typeof body.note === 'string') {
		result.note = body.note;
	}
	const classification = body.classification;
	if (classification && typeof classification === 'object' && !Array.isArray(classification)) {
		const record = classification as Record<string, unknown>;
		const weights: Record<string, number> = {};
		if (record.weights && typeof record.weights === 'object') {
			for (const [lane, value] of Object.entries(record.weights as Record<string, unknown>)) {
				if (typeof value === 'number' && Number.isFinite(value)) {
					weights[lane] = value;
				}
			}
		}
		result.classification = {
			...(typeof record.class === 'string' ? { class: record.class } : {}),
			...(Object.keys(weights).length > 0 ? { weights } : {}),
		};
	}
	const capabilities = body.capabilities;
	if (capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
		result.capabilities = capabilities as Record<string, unknown>;
	}
	if (Array.isArray(body.lanes_used)) {
		result.lanesUsed = body.lanes_used.filter((lane): lane is string => typeof lane === 'string');
	}
	if (typeof body.took_ms === 'number' && Number.isFinite(body.took_ms)) {
		result.tookMs = body.took_ms;
	}
	return result;
}

export interface MergeOptions {
	limit: number;
	/** RRF constant. Default 60, the same as the local fusion. */
	k?: number;
	localWeight?: number;
	remoteWeight?: number;
	/** Text for a server hit that came without any (looked up in the local index). */
	fillText?: (hit: CodeIndexHit) => string | undefined;
}

export interface MergeResult {
	hits: CodeIndexHit[];
	/** Hits only the server found. */
	remoteOnly: number;
	/** Hits both sides found. */
	shared: number;
}

function mergeKey(hit: { path: string; startLine: number }): string {
	return `${hit.path}:${hit.startLine}`;
}

/**
 * Reciprocal-rank fusion of the local list and the server list. A hit is the same hit when path and start line
 * match. The local copy wins when both exist (its text is the fresh working-tree text); a server-only hit gets its
 * text from the local index when it has none and a `reason` saying where it came from. Ties go to the local hit, so
 * with no server contribution the order is exactly the local order. Never throws; an empty server list returns the
 * local list untouched.
 */
export function mergeRemoteHits(
	local: readonly CodeIndexHit[],
	remote: readonly CodeIndexHit[],
	options: MergeOptions,
): MergeResult {
	if (remote.length === 0) {
		return { hits: local.slice(0, options.limit), remoteOnly: 0, shared: 0 };
	}
	const k = options.k ?? 60;
	const localWeight = options.localWeight ?? 1;
	const remoteWeight = options.remoteWeight ?? 1;
	interface Entry { hit: CodeIndexHit; score: number; order: number; fromLocal: boolean; fromRemote: boolean }
	const entries = new Map<string, Entry>();
	let order = 0;
	local.forEach((hit, rank) => {
		const key = mergeKey(hit);
		const add = localWeight / (k + rank + 1);
		const existing = entries.get(key);
		if (existing) {
			existing.score += add;
			return;
		}
		entries.set(key, { hit, score: add, order: order++, fromLocal: true, fromRemote: false });
	});
	let remoteOnly = 0;
	let shared = 0;
	const seenRemote = new Set<string>();
	remote.forEach((hit, rank) => {
		const key = mergeKey(hit);
		if (seenRemote.has(key)) {
			return;
		}
		seenRemote.add(key);
		const add = remoteWeight / (k + rank + 1);
		const existing = entries.get(key);
		if (existing) {
			existing.score += add;
			if (!existing.fromRemote) {
				existing.fromRemote = true;
				shared++;
			}
			if (!existing.hit.text && hit.text) {
				existing.hit = { ...existing.hit, text: hit.text };
			}
			if (existing.hit.endLine === undefined && hit.endLine !== undefined) {
				existing.hit = { ...existing.hit, endLine: hit.endLine };
			}
			return;
		}
		let text = hit.text;
		if (!text && options.fillText) {
			text = options.fillText(hit) ?? '';
		}
		entries.set(key, {
			hit: { ...hit, text, reason: hit.reason ?? `backend ${hit.lane}` },
			score: add,
			order: order++,
			fromLocal: false,
			fromRemote: true,
		});
		remoteOnly++;
	});
	const merged = [...entries.values()]
		.sort((a, b) => b.score - a.score || Number(b.fromLocal) - Number(a.fromLocal) || a.order - b.order)
		.slice(0, options.limit)
		.map(entry => ({ ...entry.hit, score: entry.score }));
	return { hits: merged, remoteOnly, shared };
}

export type RemoteOutcome = 'ok' | 'disabled' | 'signed-out' | 'not-synced' | 'breaker-open' | 'timeout' | 'error' | 'empty';

export interface RemoteStepStats {
	used: boolean;
	ms: number;
	outcome: RemoteOutcome;
}

/** The shape written into the retrieval jsonl under `remote`. */
export interface RemoteRetrievalMetrics {
	rerank?: RemoteStepStats;
	augment?: RemoteStepStats & { remoteHits?: number; remoteOnly?: number };
}
