/**
 * The Teenva backend side of the knowledge service: an adapter over `BackendBoost`, the failure gate (time caps and a
 * circuit breaker), the result cache, and the merge of a backend answer with the local layers.
 *
 * Policy (see `api.ts`): the backend is asked first when the user is signed in and the server advertises `knowledge`.
 * Push waits at most 400 ms, pull 700 ms. Three consecutive failures (timeout, transport error, 5xx or 429) open the
 * breaker for 60 s. Every failure is silent and the local engine answers. User and project layers exist only on this
 * machine, so they are merged into whatever the server returned.
 */

import type { BackendBoost } from '../backend-boost.ts';
import {
	knowledgeContext, knowledgeFeedback, knowledgeManifest, knowledgePack, knowledgeRule, knowledgeSearch,
	type KnowledgeContextResponse, type KnowledgeStackWire,
} from '../coding-intel-client.ts';
import { CircuitBreaker } from '../code-index/remote-routing.ts';
import type {
	KnowledgeBackendClient, KnowledgeHit, KnowledgeLevel, KnowledgePhase, KnowledgeQuery, KnowledgeResult, KnowledgeRule, KnowledgeSeverity,
} from './api.ts';
import type { KnowledgeEngine } from './engine.ts';
import { LEVELS, SEVERITIES } from './pack.ts';
import { estimateTokens } from './tokenizer.ts';

export const PUSH_CAP_MS = 400;
export const PULL_CAP_MS = 700;
export const BREAKER_FAILURES = 3;
export const BREAKER_COOLDOWN_MS = 60_000;

const LEVEL_SET = new Set<string>(['must', 'should', 'may']);
const SEVERITY_SET = new Set<string>(['block', 'warn', 'hint']);

// ------------------------------------------------------------------------------------------------------------
// Adapter
// ------------------------------------------------------------------------------------------------------------

/** Request limits of the server (`coding_knowledge.py`); a longer request would be refused with a 422. */
const MAX_QUERY = 4000;
const MAX_SEARCH_QUERY = 500;
const MAX_PATHS = 32;
const MAX_EXCLUDE = 50;
const MAX_STACK = 16;

function stackWire(q: KnowledgeQuery): KnowledgeStackWire | undefined {
	if (!q.stack) {
		return undefined;
	}
	const cap = (list: readonly string[]) => list.filter(t => t.length > 0 && t.length <= 64).slice(0, MAX_STACK);
	const out: KnowledgeStackWire = {};
	if (q.stack.languages.length) {
		out.languages = cap(q.stack.languages);
	}
	if (q.stack.frameworks.length) {
		out.frameworks = cap(q.stack.frameworks);
	}
	if (q.stack.domains.length) {
		out.domains = cap(q.stack.domains);
	}
	return Object.keys(out).length ? out : undefined;
}

function common(q: KnowledgeQuery, queryMax: number) {
	const exclude = [...new Set((q.excludeIds ?? []).filter(id => id.length > 0 && id.length <= 40))].slice(0, MAX_EXCLUDE);
	const paths = (q.activePaths ?? []).filter(p => p.length > 0 && p.length <= 300).slice(0, MAX_PATHS);
	const stack = stackWire(q);
	return {
		query: q.query.trim().slice(0, queryMax),
		...(stack ? { stack } : {}),
		...(paths.length ? { active_paths: paths } : {}),
		...(q.phase && /^[a-z][a-z-]{1,19}$/.test(q.phase) ? { phase: q.phase } : {}),
		...(exclude.length ? { exclude_ids: exclude } : {}),
		mode: q.mode ?? 'pull',
	} as const;
}

/** Validate the server's answer; entries of an unexpected shape are dropped. Undefined when the answer is not usable. */
export function toKnowledgeResult(wire: KnowledgeContextResponse | undefined, tookMs: number): KnowledgeResult | undefined {
	if (!wire || typeof wire !== 'object' || typeof wire.text !== 'string' || !Array.isArray(wire.rules)) {
		return undefined;
	}
	const rules: KnowledgeHit[] = [];
	for (const row of wire.rules) {
		if (row && typeof row.id === 'string' && LEVEL_SET.has(row.level) && SEVERITY_SET.has(row.severity)) {
			rules.push({
				id: row.id,
				level: row.level as KnowledgeLevel,
				severity: row.severity as KnowledgeSeverity,
				score: typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : 0,
				lane: typeof row.lane === 'string' ? row.lane : 'backend',
			});
		}
	}
	const gate = wire.gate && typeof wire.gate.passed === 'boolean' ? { passed: wire.gate.passed, reason: String(wire.gate.reason ?? '') } : { passed: rules.length > 0, reason: 'none' };
	return {
		text: wire.text,
		rules,
		classification: typeof wire.classification === 'string' ? wire.classification : 'task',
		gate,
		origin: 'backend',
		tookMs,
		packHash: typeof wire.pack_hash === 'string' ? wire.pack_hash : '',
	};
}

/** Map the server's `GET /knowledge/rules/{id}` record to a `KnowledgeRule`. */
export function toKnowledgeRule(raw: Record<string, unknown> | undefined): KnowledgeRule | undefined {
	if (!raw || typeof raw.id !== 'string' || typeof raw.rule !== 'string' || !LEVEL_SET.has(String(raw.level)) || !SEVERITY_SET.has(String(raw.severity))) {
		return undefined;
	}
	const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
	const applies = (raw.applies && typeof raw.applies === 'object' ? raw.applies : {}) as Record<string, unknown>;
	const out: KnowledgeRule = {
		id: raw.id,
		title: typeof raw.title === 'string' ? raw.title : raw.id,
		level: raw.level as KnowledgeLevel,
		severity: raw.severity as KnowledgeSeverity,
		rule: raw.rule,
		concern: typeof raw.concern === 'string' ? raw.concern : '',
		topics: strings(raw.topics),
		applies: {
			...(strings(applies.languages).length ? { languages: strings(applies.languages) } : {}),
			...(strings(applies.frameworks).length ? { frameworks: strings(applies.frameworks) } : {}),
			...(strings(applies.domains).length ? { domains: strings(applies.domains) } : {}),
			...(strings(applies.phases).length ? { phases: strings(applies.phases) as KnowledgePhase[] } : {}),
			...(strings(applies.globs).length ? { globs: strings(applies.globs) } : {}),
		},
	};
	for (const key of ['why', 'good', 'bad'] as const) {
		if (typeof raw[key] === 'string' && raw[key]) {
			out[key] = raw[key] as string;
		}
	}
	if (strings(raw.related).length) {
		out.related = strings(raw.related);
	}
	if (raw.defer === true || raw.defer_to_project === true) {
		out.deferToProject = true;
	}
	if (typeof raw.redirected_from === 'string') {
		out.redirectedFrom = raw.redirected_from;
	}
	return out;
}

/** The client over a `BackendBoost`. Never throws except `context`, which rejects on failures that count against the breaker. */
export function createKnowledgeBackendClient(boost: BackendBoost): KnowledgeBackendClient {
	let advertised = false;
	let refreshing: Promise<void> | undefined;
	const refresh = (): Promise<void> => {
		refreshing ??= boost.has('knowledge').then(
			has => { advertised = has; },
			() => { advertised = false; },
		).finally(() => { refreshing = undefined; });
		return refreshing;
	};
	return {
		available: () => advertised,
		refresh,
		async context(q, signal) {
			const started = Date.now();
			const pull = (q.mode ?? 'pull') === 'pull';
			// the topic filter and the limit exist on the search endpoint only; everything else uses `context`
			const useSearch = pull && ((q.topics?.length ?? 0) > 0 || q.limit !== undefined);
			const call = useSearch
				? await knowledgeSearch(boost, {
					...common(q, MAX_SEARCH_QUERY),
					...(q.topics?.length ? { topics: [...q.topics] } : {}),
					limit: Math.max(1, Math.min(8, Math.floor(q.limit ?? 4))),
				}, { signal, timeoutMs: 5_000 })
				: await knowledgeContext(boost, {
					...common(q, MAX_QUERY),
					...(q.tokenBudget ? { token_budget: Math.max(50, Math.min(2000, Math.floor(q.tokenBudget))) } : {}),
					...(q.detail ? { detail: true } : {}),
				}, { signal, timeoutMs: 5_000 });
			if (call.failed) {
				if (call.status === undefined && !await boost.has('knowledge')) {
					advertised = false;
					return undefined;
				}
				throw new Error(`knowledge backend failed${call.status ? ` (${call.status})` : ''}`);
			}
			return toKnowledgeResult(call.value, Date.now() - started);
		},
		async manifest() {
			const m = await knowledgeManifest(boost);
			return m ? { packVersion: m.pack_version, packHash: m.pack_hash } : undefined;
		},
		pack: ifNoneMatch => knowledgePack(boost, ifNoneMatch),
		feedback: (ruleId, outcome) => knowledgeFeedback(boost, ruleId, outcome as 'applied' | 'ignored' | 'wrong'),
		async rule(id, signal) {
			return toKnowledgeRule(await knowledgeRule(boost, id, { signal }));
		},
	};
}

// ------------------------------------------------------------------------------------------------------------
// Failure gate: time cap + circuit breaker
// ------------------------------------------------------------------------------------------------------------

export interface GateOptions {
	now?: () => number;
	pushCapMs?: number;
	pullCapMs?: number;
	failures?: number;
	cooldownMs?: number;
}

export type BackendAttempt =
	| { kind: 'ok'; result: KnowledgeResult }
	| { kind: 'declined' }
	| { kind: 'failed' }
	| { kind: 'skipped'; reason: 'unavailable' | 'circuit-open' | 'aborted' };

/** Wraps a client with the time caps and the breaker. `attempt` never throws and never takes longer than the cap. */
export class BackendGate {
	readonly breaker: CircuitBreaker;
	private lastOk: boolean | undefined;

	private readonly client: KnowledgeBackendClient | undefined;
	private readonly pushCap: number;
	private readonly pullCap: number;

	constructor(client: KnowledgeBackendClient | undefined, options: GateOptions = {}) {
		this.client = client;
		this.pushCap = options.pushCapMs ?? PUSH_CAP_MS;
		this.pullCap = options.pullCapMs ?? PULL_CAP_MS;
		this.breaker = new CircuitBreaker({ threshold: options.failures ?? BREAKER_FAILURES, cooldownMs: options.cooldownMs ?? BREAKER_COOLDOWN_MS, now: options.now });
	}

	get state(): 'unavailable' | 'ok' | 'circuit-open' {
		if (!this.client || !this.client.available()) {
			return 'unavailable';
		}
		return this.breaker.isOpen ? 'circuit-open' : 'ok';
	}

	async attempt(q: KnowledgeQuery, signal?: AbortSignal, capMs?: number): Promise<BackendAttempt> {
		const client = this.client;
		if (!client) {
			return { kind: 'skipped', reason: 'unavailable' };
		}
		if (signal?.aborted) {
			return { kind: 'skipped', reason: 'aborted' };
		}
		const cap = capMs ?? ((q.mode ?? 'pull') === 'push' ? this.pushCap : this.pullCap);
		const timeout = new AbortController();
		const timer = setTimeout(() => timeout.abort(), cap);
		const onAbort = () => timeout.abort();
		signal?.addEventListener('abort', onAbort, { once: true });
		const cancelled = new Promise<'cancelled'>(resolve => timeout.signal.addEventListener('abort', () => resolve('cancelled'), { once: true }));
		try {
			// one budget for everything: learning what the server offers counts against the same cap
			if (client.refresh) {
				const known = await Promise.race([client.refresh().then(() => 'done' as const, () => 'done' as const), cancelled]);
				if (known === 'cancelled') {
					return signal?.aborted ? { kind: 'skipped', reason: 'aborted' } : { kind: 'skipped', reason: 'unavailable' };
				}
			}
			if (!client.available()) {
				return { kind: 'skipped', reason: 'unavailable' };
			}
			if (!this.breaker.canAttempt()) {
				return { kind: 'skipped', reason: 'circuit-open' };
			}
			const outcome = await Promise.race([
				client.context(q, timeout.signal).then(
					result => ({ kind: 'done' as const, result }),
					() => ({ kind: 'error' as const }),
				),
				cancelled.then(() => ({ kind: 'timeout' as const })),
			]);
			if (outcome.kind === 'done') {
				this.breaker.recordSuccess();
				this.lastOk = true;
				return outcome.result ? { kind: 'ok', result: outcome.result } : { kind: 'declined' };
			}
			if (signal?.aborted) {
				return { kind: 'skipped', reason: 'aborted' };
			}
			this.breaker.recordFailure();
			this.lastOk = false;
			return { kind: 'failed' };
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			timeout.abort();
		}
	}

	/** Did the last attempt reach the server? Undefined before the first one. */
	get lastAttemptOk(): boolean | undefined {
		return this.lastOk;
	}
}

// ------------------------------------------------------------------------------------------------------------
// Result cache
// ------------------------------------------------------------------------------------------------------------

/** A small LRU with a time to live. */
export class ResultCache<V> {
	private readonly map = new Map<string, { at: number; value: V }>();

	private readonly capacity: number;
	private readonly ttlMs: number;
	private readonly now: () => number;

	constructor(capacity = 128, ttlMs = 10 * 60_000, now: () => number = Date.now) {
		this.capacity = capacity;
		this.ttlMs = ttlMs;
		this.now = now;
	}

	get(key: string): V | undefined {
		const hit = this.map.get(key);
		if (!hit) {
			return undefined;
		}
		if (this.now() - hit.at > this.ttlMs) {
			this.map.delete(key);
			return undefined;
		}
		this.map.delete(key);
		this.map.set(key, hit);
		return hit.value;
	}

	set(key: string, value: V): void {
		this.map.delete(key);
		this.map.set(key, { at: this.now(), value });
		while (this.map.size > this.capacity) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			this.map.delete(oldest);
		}
	}

	clear(): void {
		this.map.clear();
	}

	get size(): number {
		return this.map.size;
	}
}

/** Lower case, collapsed whitespace: queries that differ only by that share a cache entry. */
export function normalizeQueryKey(query: string): string {
	return query.toLowerCase().replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------------------------------------------------
// Merge
// ------------------------------------------------------------------------------------------------------------

/** `[ID] ...` lines of a rendered text; indented continuation lines (detail) belong to the line above. */
export function splitRuleLines(text: string): Map<string, string> {
	const out = new Map<string, string>();
	let current: string | undefined;
	for (const line of text.split('\n')) {
		const m = /^\[([A-Za-z0-9_.-]+)\]/.exec(line);
		if (m) {
			current = m[1].toUpperCase();
			out.set(current, line);
		} else if (current && /^\s+\S/.test(line)) {
			out.set(current, `${out.get(current)}\n${line}`);
		}
	}
	return out;
}

interface Entry {
	hit: KnowledgeHit;
	line: string;
	/** 0 = a user or project layer rule (local only), 1 = from the server. */
	source: 0 | 1;
	concernId: number;
	rank: number;
}

const SEVERITY_ORDER: Record<string, number> = { block: 0, warn: 1, hint: 2 };

export interface MergeInput {
	backend: KnowledgeResult;
	local: KnowledgeResult;
	engine: KnowledgeEngine;
	query: KnowledgeQuery;
	budgetTokens: number;
}

/**
 * Server ranking first; rules that exist only in the user and project layers are always included and win over a server
 * rule of the same concern (they are more specific); rules a layer disabled are dropped from the server answer; rules a
 * layer re-levelled are rendered from the local pack so the override holds. Rules the local pack does not know (a newer
 * server pack) keep the server's line. Ids in `excludeIds` never appear. Lines are packed in rank order within the
 * budget and shown by severity, then layer rules first, then server rank.
 */
export function mergeResults(input: MergeInput): KnowledgeResult {
	const { backend, local, engine, query } = input;
	const pack = engine.pack;
	const exclude = new Set((query.excludeIds ?? []).map(id => id.toUpperCase()));
	const backendLines = splitRuleLines(backend.text);
	const entries: Entry[] = [];

	backend.rules.forEach((hit, rank) => {
		const id = hit.id.toUpperCase();
		if (exclude.has(id)) {
			return;
		}
		const found = engine.indexOf(id);
		if (found) {
			const i = found.index;
			if (pack.enabled && !pack.enabled[i]) {
				return;
			}
			if (exclude.has(pack.ids[i])) {
				return;
			}
			if (pack.layerOf[i] >= 2) {
				// a layer changed this rule on this machine: the local rendering carries the override
				entries.push({
					hit: { id: pack.ids[i], level: LEVELS[pack.level[i]], severity: SEVERITIES[pack.severity[i]], score: hit.score, lane: hit.lane },
					line: rank === 0 && query.detail ? engine.detailText(i) : engine.renderLine(i), source: 1, concernId: pack.concernId[i], rank,
				});
				return;
			}
			entries.push({ hit, line: backendLines.get(id) ?? engine.renderLine(i), source: 1, concernId: pack.concernId[i], rank });
			return;
		}
		const line = backendLines.get(id);
		if (line !== undefined) {
			entries.push({ hit, line, source: 1, concernId: -1 - rank, rank });
		}
	});

	// rules only this machine has (user and project layers) that the local engine ranked for this query
	const localRules = splitRuleLines(local.text);
	local.rules.forEach((hit, rank) => {
		const found = engine.indexOf(hit.id);
		if (!found || pack.layerOf[found.index] < 2 || (pack.enabled && !pack.enabled[found.index])) {
			return;
		}
		const i = found.index;
		const id = pack.ids[i];
		if (exclude.has(id)) {
			return;
		}
		const existing = entries.findIndex(e => e.hit.id === id);
		const line = localRules.get(id) ?? engine.renderLine(i);
		const entry: Entry = { hit: { ...hit, id }, line, source: 0, concernId: pack.concernId[i], rank };
		if (existing >= 0) {
			entries[existing] = { ...entry, rank: entries[existing].rank };
			return;
		}
		// the same concern from the server is replaced: the layer rule is the project's own word on it
		const sameConcern = entries.findIndex(e => e.concernId === entry.concernId && e.source === 1);
		if (sameConcern >= 0) {
			entries.splice(sameConcern, 1);
		}
		entries.push(entry);
	});

	// one rule per concern, first (best) wins; then the budget in rank order
	const byRank = entries.slice().sort((a, b) => (a.source - b.source) || (a.rank - b.rank));
	const seenConcern = new Set<number>();
	const chosen: Entry[] = [];
	let used = 0;
	const budget = input.budgetTokens;
	const limit = query.limit ?? Number.POSITIVE_INFINITY;
	for (const e of byRank) {
		if (chosen.length >= limit) {
			break;
		}
		if (e.concernId >= 0 && seenConcern.has(e.concernId)) {
			continue;
		}
		const cost = estimateTokens(e.line) + 1;
		if (used + cost > budget) {
			continue;
		}
		used += cost;
		seenConcern.add(e.concernId);
		chosen.push(e);
	}
	chosen.sort((a, b) => (SEVERITY_ORDER[a.hit.severity] - SEVERITY_ORDER[b.hit.severity]) || (a.source - b.source) || (a.rank - b.rank));

	const fromBackend = chosen.some(e => e.source === 1);
	const fromLayers = chosen.some(e => e.source === 0);
	return {
		text: chosen.map(e => e.line).join('\n'),
		rules: chosen.map(e => e.hit),
		classification: backend.classification,
		gate: chosen.length ? { passed: true, reason: fromBackend ? backend.gate.reason : 'layer-rule' } : backend.gate.passed ? { passed: false, reason: 'excluded' } : backend.gate,
		origin: fromLayers ? 'merged' : 'backend',
		tookMs: backend.tookMs,
		packHash: backend.packHash || local.packHash,
	};
}
