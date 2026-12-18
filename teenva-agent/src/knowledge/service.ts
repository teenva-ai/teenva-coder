/**
 * The editor-side Teenva Knowledge service: implements `KnowledgeService` from `api.ts`.
 *
 * It owns the effective pack (bundled or downloaded, plus the user and project layers), the local engine over it, the
 * backend gate (time caps and circuit breaker), the result cache and the stack detector. Nothing here throws; a missing
 * or broken pack degrades to empty results and `hasPack()` is false so callers return a pack-required error (v1 cards retired).
 */

import type {
	KnowledgeBackendClient, KnowledgeDetector, KnowledgeDigest, KnowledgeFileAttach, KnowledgeHit, KnowledgeLayer, KnowledgeMode, KnowledgeQuery,
	KnowledgeResult, KnowledgeRule, KnowledgeService, KnowledgeStack, KnowledgeStatus,
} from './api.ts';
import { loadBundledPack } from './bundled.ts';
import { KnowledgeEngine, type EngineHit } from './engine.ts';
import { applyLayers, parseLayerSources, type LayerSource, type ParsedLayers, type YamlParse } from './layers.ts';
import { LEVELS, SEVERITIES, type KnowledgePack } from './pack.ts';
import { BackendGate, mergeResults, normalizeQueryKey, ResultCache, type GateOptions } from './remote.ts';
import { expandTopics } from './topics.ts';
import { createStackDetector, stackKey, resolveStack, stackToApi, type StackDetector } from './stack.ts';

export const DEFAULT_PUSH_BUDGET = 400;
export const DEFAULT_PULL_BUDGET = 450;

export interface KnowledgeServiceOptions {
	/** The base pack. Default: the bundled pack (loaded lazily on first use). */
	pack?: KnowledgePack;
	/** False: do not fall back to the bundled pack when `pack` is missing (tests of the no-pack path). Default true. */
	loadBundled?: boolean;
	packSource?: 'bundled' | 'server';
	/** Problems found while loading the base pack, reported by `status()`. */
	packProblems?: readonly string[];
	client?: KnowledgeBackendClient;
	yaml?: YamlParse;
	gate?: GateOptions;
	cacheSize?: number;
	cacheTtlMs?: number;
	now?: () => number;
}

const EMPTY_STACK: KnowledgeStack = { languages: [], frameworks: [], domains: [] };

function emptyResult(packHash: string, reason: string, took: number): KnowledgeResult {
	return { text: '', rules: [], classification: 'task', gate: { passed: false, reason }, origin: 'local', tookMs: took, packHash };
}

function cloneResult(r: KnowledgeResult, tookMs: number): KnowledgeResult {
	return { ...r, rules: r.rules.map(h => ({ ...h })), gate: { ...r.gate }, tookMs };
}

export class KnowledgeServiceImpl implements KnowledgeService {
	private base: KnowledgePack | undefined;
	private baseSource: 'bundled' | 'server';
	private baseProblems: string[];
	private baseLoaded: boolean;
	private effective: KnowledgePack | undefined;
	private engine: KnowledgeEngine | undefined;
	private counts: Partial<Record<KnowledgeLayer, number>> = {};
	private layerProblems: string[] = [];
	private parsed: ParsedLayers | undefined;
	private layerProvider: (() => Promise<readonly LayerSource[]> | readonly LayerSource[]) | undefined;
	private yaml: YamlParse | undefined;
	private client: KnowledgeBackendClient | undefined;
	private gate: BackendGate;
	private readonly gateOptions: GateOptions;
	private readonly cache: ResultCache<KnowledgeResult>;
	private detector: StackDetector | undefined;
	private version = 0;
	private readonly feedbackSent = new Set<string>();
	private syncProblem: string | undefined;

	constructor(options: KnowledgeServiceOptions = {}) {
		this.baseSource = options.packSource ?? 'bundled';
		this.baseProblems = [...(options.packProblems ?? [])];
		this.base = options.pack;
		this.baseLoaded = options.pack !== undefined || options.loadBundled === false;
		this.yaml = options.yaml;
		this.client = options.client;
		this.gateOptions = { now: options.now, ...options.gate };
		this.gate = new BackendGate(this.client, this.gateOptions);
		this.cache = new ResultCache(options.cacheSize ?? 128, options.cacheTtlMs ?? 10 * 60_000, options.now);
		if (this.base) {
			this.rebuild();
		}
	}

	// -- wiring -----------------------------------------------------------------------------------------------

	/** The bundled pack is loaded on first use so importing this module costs nothing. */
	private ensure(): KnowledgeEngine | undefined {
		if (!this.baseLoaded) {
			this.baseLoaded = true;
			const loaded = loadBundledPack();
			this.base = loaded.pack;
			this.baseProblems = loaded.problems;
			this.baseSource = 'bundled';
			this.rebuild();
		}
		return this.engine;
	}

	/** True when a pack is loaded. False means the caller should return a pack-required error (v1 cards retired). */
	hasPack(): boolean {
		return this.ensure() !== undefined;
	}

	setBackendClient(client: KnowledgeBackendClient | undefined): void {
		this.client = client;
		this.gate = new BackendGate(client, this.gateOptions);
		this.cache.clear();
	}

	setYamlParser(yaml: YamlParse | undefined): void {
		this.yaml = yaml;
	}

	/** The last pack download or validation problem (shown in `status().problems`); undefined clears it. */
	setSyncProblem(problem: string | undefined): void {
		this.syncProblem = problem;
	}

	/** Install the pack hot swap: a validated pack (for example downloaded from the server) replaces the base pack. */
	swapPack(pack: KnowledgePack, source: 'bundled' | 'server' = 'server'): void {
		this.base = pack;
		this.baseSource = source;
		this.baseProblems = [];
		this.baseLoaded = true;
		this.rebuild();
	}

	/** Set the layer files directly (tests, hosts that read files themselves) and rebuild. */
	setLayerSources(sources: readonly LayerSource[]): void {
		this.ensure();
		this.parsed = parseLayerSources(sources, this.yaml);
		this.rebuild();
	}

	/** Where `reloadLayers` reads the user and project files from. The extension owns file watching and the 500 ms debounce. */
	setLayerProvider(provider: (() => Promise<readonly LayerSource[]> | readonly LayerSource[]) | undefined): void {
		this.layerProvider = provider;
	}

	/** Re-read the layer files from the provider and rebuild the effective pack. Never throws. */
	async reloadLayers(): Promise<void> {
		if (!this.layerProvider) {
			return;
		}
		try {
			this.setLayerSources(await this.layerProvider());
		} catch (error) {
			this.layerProblems = [`layer files could not be read: ${error instanceof Error ? error.message : String(error)}`];
		}
	}

	private rebuild(): void {
		const base = this.base;
		this.version++;
		this.cache.clear();
		this.detector = undefined;
		if (!base) {
			this.effective = undefined;
			this.engine = undefined;
			this.counts = {};
			this.layerProblems = this.parsed?.problems ?? [];
			return;
		}
		const parsed = this.parsed;
		const hasLayers = !!parsed && (parsed.rules.length + parsed.disable.length + parsed.overrides.length > 0);
		if (parsed && hasLayers) {
			const applied = applyLayers(base, parsed, this.baseSource);
			this.effective = applied.pack;
			this.counts = applied.counts;
			this.layerProblems = applied.problems;
		} else {
			this.effective = base;
			this.counts = { [this.baseSource === 'server' ? 'server' : 'builtin']: base.n };
			this.layerProblems = parsed?.problems ?? [];
		}
		this.engine = new KnowledgeEngine(this.effective);
	}

	// -- status -----------------------------------------------------------------------------------------------

	status(): KnowledgeStatus {
		this.ensure();
		const pack = this.effective;
		let active = 0;
		if (pack) {
			const enabled = pack.enabled;
			active = pack.n;
			if (enabled) {
				active = 0;
				for (let i = 0; i < enabled.length; i++) {
					active += enabled[i];
				}
			}
		}
		return {
			packHash: this.base?.packHash ?? '',
			packVersion: this.base?.packVersion ?? '',
			packSource: this.baseSource,
			activeRules: active,
			layers: { ...this.counts },
			backend: this.gate.state,
			problems: [...this.baseProblems, ...this.layerProblems, ...(this.syncProblem ? [`sync: ${this.syncProblem}`] : [])],
		};
	}

	// -- retrieval --------------------------------------------------------------------------------------------

	queryLocal(q: KnowledgeQuery): KnowledgeResult {
		const engine = this.ensure();
		const mode: KnowledgeMode = q.mode ?? 'pull';
		const packHash = this.base?.packHash ?? '';
		if (!engine) {
			return emptyResult(packHash, 'no-pack', 0);
		}
		try {
			const text = typeof q.query === 'string' ? q.query : '';
			if (!text.trim()) {
				return emptyResult(packHash, 'empty-query', 0);
			}
			const r = engine.query(text, {
				stack: q.stack, activePaths: q.activePaths, phase: q.phase, excludeIds: q.excludeIds,
				tokenBudget: q.tokenBudget ?? (mode === 'push' ? DEFAULT_PUSH_BUDGET : DEFAULT_PULL_BUDGET),
				detail: mode === 'push' ? true : q.detail === true, mode, topics: expandTopics(q.topics), limit: q.limit,
			});
			return {
				text: r.text,
				rules: r.hits.map(h => this.toHit(engine, h)),
				classification: r.classification,
				gate: r.gate,
				origin: 'local',
				tookMs: r.tookMs,
				packHash,
			};
		} catch {
			return emptyResult(packHash, 'error', 0);
		}
	}

	private toHit(engine: KnowledgeEngine, h: EngineHit): KnowledgeHit {
		const p = engine.pack;
		return { id: h.id, level: LEVELS[p.level[h.index]], severity: SEVERITIES[p.severity[h.index]], score: h.score, lane: h.lane };
	}

	private cacheKey(q: KnowledgeQuery, mode: KnowledgeMode): string {
		const engine = this.engine;
		let stack = '';
		if (engine) {
			stack = stackKey(resolveStack(engine.pack.vocab, q.stack, q.activePaths, q.query, true));
		}
		return JSON.stringify([
			normalizeQueryKey(q.query), stack, mode, this.base?.packHash ?? '', this.version, q.phase ?? '',
			(q.activePaths ?? []).slice(0, 8), [...(q.excludeIds ?? [])].sort(), q.tokenBudget ?? 0, q.detail === true, [...(q.topics ?? [])].sort(), q.limit ?? 0,
		]);
	}

	async query(q: KnowledgeQuery, signal?: AbortSignal): Promise<KnowledgeResult> {
		const t0 = performance.now();
		try {
			const engine = this.ensure();
			const mode: KnowledgeMode = q.mode ?? 'pull';
			const text = typeof q.query === 'string' ? q.query : '';
			if (!text.trim()) {
				return emptyResult(this.base?.packHash ?? '', 'empty-query', 0);
			}
			const key = this.cacheKey(q, mode);
			const hit = this.cache.get(key);
			if (hit) {
				return cloneResult(hit, performance.now() - t0);
			}
			// the backend call starts first and runs while the local engine answers (lexical, ~1 ms)
			const attempt = this.gate.attempt({ ...q, mode }, signal);
			const local = this.queryLocal({ ...q, mode });
			const got = await attempt;
			let result: KnowledgeResult;
			let cacheable = true;
			if (got.kind === 'ok' && engine) {
				result = mergeResults({
					backend: got.result, local, engine, query: { ...q, mode },
					budgetTokens: q.tokenBudget ?? (mode === 'push' ? DEFAULT_PUSH_BUDGET : DEFAULT_PULL_BUDGET),
				});
			} else {
				result = local;
				cacheable = got.kind === 'declined' || (got.kind === 'skipped' && got.reason === 'unavailable');
			}
			result = { ...result, tookMs: performance.now() - t0 };
			if (cacheable) {
				this.cache.set(key, result);
			}
			return cloneResult(result, result.tookMs);
		} catch {
			return emptyResult(this.base?.packHash ?? '', 'error', performance.now() - t0);
		}
	}

	// -- digest, rules, files -----------------------------------------------------------------------------------

	digest(stack: KnowledgeStack, budgetTokens: number): KnowledgeDigest {
		const engine = this.ensure();
		if (!engine) {
			return { text: '', ruleIds: [], tokens: 0 };
		}
		try {
			const d = engine.digest(stack, Math.max(0, Math.floor(budgetTokens)));
			return { text: d.text, ruleIds: [...d.ruleIds], tokens: d.tokens };
		} catch {
			return { text: '', ruleIds: [], tokens: 0 };
		}
	}

	get(id: string): KnowledgeRule | undefined {
		try {
			return this.ensure()?.get(id);
		} catch {
			return undefined;
		}
	}

	/** Like `get`, and when the local detail file is not available asks the backend for `why`, `good` and `bad` (within 700 ms). */
	async getDetailed(id: string, signal?: AbortSignal): Promise<KnowledgeRule | undefined> {
		const local = this.get(id);
		if (local && (local.why || local.good || local.bad || this.base?.hasDetail())) {
			return local;
		}
		const client = this.client;
		if (client?.rule && client.available() && !this.gate.breaker.isOpen) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const remote = await Promise.race([
					client.rule(id, signal),
					new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 700); }),
				]);
				if (remote) {
					return local ? { ...local, why: remote.why ?? local.why, good: remote.good ?? local.good, bad: remote.bad ?? local.bad } : remote;
				}
			} catch {
				// local answer below
			} finally {
				clearTimeout(timer);
			}
		}
		return local;
	}

	forFile(filePath: string, stack: KnowledgeStack, opts: { exclude: ReadonlySet<string>; max: number; budgetTokens: number }): KnowledgeFileAttach {
		const engine = this.ensure();
		if (!engine || opts.max <= 0 || opts.budgetTokens <= 0) {
			return { text: '', ruleIds: [] };
		}
		try {
			const idx = engine.rulesForFile(filePath, stack, opts.exclude, opts.max, opts.budgetTokens);
			if (!idx.length) {
				return { text: '', ruleIds: [] };
			}
			const p = engine.pack;
			const lines = idx.slice().sort((a, b) => (p.severity[a] - p.severity[b]) || (idx.indexOf(a) - idx.indexOf(b))).map(i => engine.renderLine(i));
			return { text: `Teenva rules for ${filePath}:\n${lines.join('\n')}`, ruleIds: idx.map(i => p.ids[i]) };
		} catch {
			return { text: '', ruleIds: [] };
		}
	}

	mustRulesFor(changedFiles: readonly string[], stack: KnowledgeStack, max = 12): KnowledgeRule[] {
		const engine = this.ensure();
		if (!engine) {
			return [];
		}
		try {
			return engine.mustRules(changedFiles, stack, max).map(i => engine.rule(i));
		} catch {
			return [];
		}
	}

	detectStack(input: { files: readonly string[]; manifests?: Readonly<Record<string, string>>; explicit?: Partial<KnowledgeStack> }): KnowledgeStack {
		const engine = this.ensure();
		if (!engine) {
			return { ...EMPTY_STACK };
		}
		try {
			this.detector ??= createStackDetector(engine.pack.vocab);
			return this.detector.detect(input);
		} catch {
			return { ...EMPTY_STACK };
		}
	}

	/** The compiled detectors of the active pack (`pack.detectors.items`); empty when there is no pack. */
	detectors(): readonly KnowledgeDetector[] {
		const raw = this.ensure()?.pack.detectors as { items?: unknown } | undefined;
		return Array.isArray(raw?.items) ? raw.items as KnowledgeDetector[] : [];
	}

	feedback(ruleId: string, outcome: 'applied' | 'ignored' | 'wrong'): void {
		try {
			const client = this.client;
			if (!client || !client.available() || this.gate.breaker.isOpen || !this.ensure()?.known(ruleId)) {
				return;
			}
			const key = `${ruleId}:${outcome}`;
			if (this.feedbackSent.has(key)) {
				return;
			}
			this.feedbackSent.add(key);
			void client.feedback(ruleId, outcome).catch(() => undefined);
		} catch {
			// feedback is best effort
		}
	}

	/** Resolve a stack the same way the engine does (aliases, implied domains), for callers that need the canonical form. */
	resolveStack(stack: Partial<KnowledgeStack> | undefined): KnowledgeStack {
		const engine = this.ensure();
		return engine ? stackToApi(resolveStack(engine.pack.vocab, stack, undefined, '', false)) : { ...EMPTY_STACK };
	}
}

let singleton: KnowledgeServiceImpl | undefined;

/** The process-wide service. Created on first use over the bundled pack; the host wires the backend and the layers. */
export function getKnowledgeService(): KnowledgeServiceImpl {
	singleton ??= new KnowledgeServiceImpl();
	return singleton;
}

/** Replace (or drop, with undefined) the process-wide service. For tests and hosts that build their own. */
export function setKnowledgeService(service: KnowledgeServiceImpl | undefined): void {
	singleton = service;
}

export function createKnowledgeService(options: KnowledgeServiceOptions = {}): KnowledgeServiceImpl {
	return new KnowledgeServiceImpl(options);
}
