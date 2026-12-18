/**
 * Offline retrieval ablation for the editor-local pipeline.
 *
 * Indexes a corpus (real repos, read-only) into a temp store and scores Recall@1/3/5/10 and MRR overall and per
 * query class for: the full pipeline, each lane alone, lexical lanes only, with and without neural, with and
 * without rerank.
 *
 * `TEENVA_RETRIEVAL_SRC` points at another `src` directory (it must contain `code-index/` and `search-index.ts`).
 * That is how a baseline snapshot of the old code is scored next to the current code.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hitMatches, rankedMetrics, type JudgedQuery, type RankedHit, type RankedMetrics } from '../src/code-index/metrics.ts';
import type { CorpusFile, QueryClassLabel, RealQuestion } from './retrieval-corpus.ts';
import { QUERY_CLASSES } from './retrieval-corpus.ts';

export interface EvalHit extends RankedHit {
	lane?: string;
}

export interface AblationConfig {
	id: string;
	label: string;
	/** True when the config uses neural vectors. The runner enables the store's embedder for it and disables it otherwise. */
	neural: boolean;
	run(store: EvalStore, query: string): Promise<EvalHit[] | { hits: EvalHit[]; queryClass?: string }>;
}

/** The slice of CodeIndexStore the harness touches. Lane methods are private in the store, so they are reached by name. */
export interface EvalStore {
	queryAsync(query: string, limit: number, options?: unknown): Promise<{ hits: EvalHit[]; queryClass?: string }>;
	query(query: string, limit: number): { hits: EvalHit[] };
	upsertFile(filePath: string, content: string, mtimeMs?: number): unknown;
	upsertFileAsync(filePath: string, content: string, mtimeMs?: number): Promise<unknown>;
	backfillNeural(limit: number): Promise<number>;
	setEmbedder(embedder: unknown): void;
	reresolveImports?(): unknown;
	fileCount(): number;
	listPaths(): string[];
	close(): void;
	[lane: string]: unknown;
}

interface Modules {
	srcDir: string;
	CodeIndexStore: { openWorkspace(root: string, embedder?: unknown): EvalStore };
	createEmbedder(config?: Record<string, unknown>): { enabled: boolean; dims: number; embed(texts: string[]): Promise<number[][]> };
	rerankHits(query: string, hits: readonly EvalHit[], limit?: number): EvalHit[];
	reciprocalRankFusion(lanes: readonly EvalHit[][], limit: number, k?: number, weights?: readonly number[]): EvalHit[];
	collapseHits(hits: readonly EvalHit[], options?: { perFileCap?: number; maxHits?: number }): EvalHit[];
	demoteRelated?(hits: readonly EvalHit[], protect?: number): EvalHit[];
}

export const EVAL_LIMIT = 10;

/** Loads the retrieval modules from the current source, or from `TEENVA_RETRIEVAL_SRC` when set. */
export async function loadModules(srcDir = process.env.TEENVA_RETRIEVAL_SRC || path.join(import.meta.dirname, '../src')): Promise<Modules> {
	const load = async (rel: string): Promise<Record<string, unknown>> => import(pathToFileURL(path.join(srcDir, rel)).href) as Promise<Record<string, unknown>>;
	const store = await load('code-index/store.ts');
	const embeddings = await load('code-index/embeddings.ts');
	const rerank = await load('code-index/rerank.ts');
	const collapse = await load('code-index/collapse.ts');
	return {
		srcDir,
		CodeIndexStore: store.CodeIndexStore as Modules['CodeIndexStore'],
		createEmbedder: embeddings.createEmbedder as Modules['createEmbedder'],
		rerankHits: rerank.rerankHits as Modules['rerankHits'],
		reciprocalRankFusion: store.reciprocalRankFusion as Modules['reciprocalRankFusion'],
		collapseHits: collapse.collapseHits as Modules['collapseHits'],
		demoteRelated: collapse.demoteRelated as Modules['demoteRelated'],
	};
}

const LANES = [
	{ id: 'path', method: 'queryPaths' },
	{ id: 'symbol', method: 'querySymbols' },
	{ id: 'fts', method: 'queryFts' },
	{ id: 'hash', method: 'queryHash' },
	{ id: 'graph', method: 'queryGraph' },
	{ id: 'ref', method: 'queryRefs' },
] as const;

function callLane(store: EvalStore, method: string, query: string): EvalHit[] | undefined {
	const fn = store[method];
	if (typeof fn !== 'function') {
		return undefined;
	}
	try {
		const out = (fn as (q: string, l: number) => unknown).call(store, query, EVAL_LIMIT);
		return Array.isArray(out) ? out as EvalHit[] : undefined;
	} catch {
		return undefined;
	}
}

async function neuralLane(store: EvalStore, query: string): Promise<EvalHit[]> {
	const fn = store.queryNeural;
	if (typeof fn !== 'function') {
		return [];
	}
	try {
		const out = await (fn as (q: string, l: number) => Promise<unknown>).call(store, query, EVAL_LIMIT);
		return Array.isArray(out) ? out as EvalHit[] : [];
	} catch {
		return [];
	}
}

interface StageFlags {
	parents: boolean;
	related: boolean;
	rerank: boolean;
	collapse: boolean;
	/** Rank neighbours after the first `limit` retrieved hits (only when the source has `demoteRelated`). */
	demote?: boolean;
	/** Fuse neural at this weight instead of the class weight. */
	neuralWeight?: number;
}

/**
 * `queryAsync` rebuilt from the store's own private stages (same order, same constants), so each stage can be switched
 * off. With every flag on it must give the same hits as `queryAsync`.
 */
async function stagedPipeline(mods: Modules, store: EvalStore, query: string, flags: StageFlags): Promise<EvalHit[]> {
	const call = <T>(name: string, ...args: unknown[]): T => (store[name] as (...a: unknown[]) => T).apply(store, args);
	const limit = EVAL_LIMIT;
	const wide = Math.max(limit * 2, 16);
	const lexical = call<{ weights: { neural: number }; fused: EvalHit[] }>('lexicalSearch', query.trim(), wide, undefined);
	const neuralWeight = flags.neuralWeight ?? lexical.weights.neural;
	const neural = neuralWeight > 0 ? await call<Promise<EvalHit[]>>('queryNeural', query.trim(), Math.max(limit, 8)) : [];
	const seed = neural.length > 0 ? mods.reciprocalRankFusion([lexical.fused, neural], wide, 60, [1, neuralWeight]) : lexical.fused;
	const withParents = flags.parents ? call<EvalHit[]>('expandParents', seed, wide) : seed;
	const withRelated = flags.related ? call<EvalHit[]>('expandRelated', withParents, wide) : withParents;
	const withRecency = call<EvalHit[]>('applyRecency', withRelated, undefined);
	const reranked = flags.rerank ? mods.rerankHits(query, withRecency, limit * 3) : withRecency.slice(0, limit * 3);
	const ranked = flags.demote !== false && mods.demoteRelated ? mods.demoteRelated(reranked, limit) : reranked;
	return flags.collapse ? mods.collapseHits(ranked, { perFileCap: 3, maxHits: limit }) : ranked.slice(0, limit);
}

/** Stage-by-stage variants of the full pipeline. Only built when `TEENVA_RETRIEVAL_EVAL_STAGES=1`. */
function stageConfigs(mods: Modules): AblationConfig[] {
	const all: StageFlags = { parents: true, related: true, rerank: true, collapse: true };
	const variants: Array<[string, string, StageFlags]> = [
		['stage:all', 'pipeline rebuilt, every stage on (must equal full)', all],
		['stage:no-expansion', 'pipeline: no parents, no related', { ...all, parents: false, related: false }],
		['stage:parents-only', 'pipeline: parents only', { ...all, related: false }],
		['stage:related-only', 'pipeline: related only', { ...all, parents: false }],
		['stage:no-demote', 'pipeline: neighbours not demoted', { ...all, demote: false }],
		['stage:no-collapse', 'pipeline: no collapse', { ...all, collapse: false }],
		['stage:no-rerank', 'pipeline: no rerank', { ...all, rerank: false }],
		['stage:neural-1', 'pipeline: neural weight 1', { ...all, neuralWeight: 1 }],
		['stage:bare', 'pipeline: seed only (no expansion, rerank or collapse)', { parents: false, related: false, rerank: false, collapse: false }],
	];
	return variants.map(([id, label, flags]) => ({
		id,
		label,
		neural: true,
		run: (store, query) => stagedPipeline(mods, store, query, flags),
	}));
}

/** Lane-weight experiments on the full pipeline (per-query `laneWeights`, no env needed). Only with `TEENVA_RETRIEVAL_EVAL_STAGES=1`. */
function weightConfigs(): AblationConfig[] {
	const variants: Array<[string, Record<string, Record<string, number>>]> = [
		['concept-neural-1.5', { concept: { neural: 1.5 } }],
		['concept-neural-1.5-fts-3', { concept: { neural: 1.5, fts: 3 } }],
		['concept-neural-1', { concept: { neural: 1 } }],
		['error-neural-0.3', { error: { neural: 0.3 } }],
		['error-neural-0', { error: { neural: 0 } }],
		['usage-neural-0.4', { usage: { neural: 0.4 } }],
		['concept-1.5+error-0.3', { concept: { neural: 1.5 }, error: { neural: 0.3 } }],
	];
	return variants.map(([id, laneWeights]) => ({
		id: `weights:${id}`,
		label: `full pipeline, lane weights ${id}`,
		neural: true,
		run: async (store, query) => (await store.queryAsync(query, EVAL_LIMIT, { laneWeights })).hits,
	}));
}

/** The ablation configs. Rerank and neural toggles are composed from the store's own stages. */
export function buildConfigs(mods: Modules, options: { neuralAvailable: boolean }): AblationConfig[] {
	const configs: AblationConfig[] = [
		{
			id: 'full',
			label: options.neuralAvailable ? 'full pipeline (queryAsync)' : 'full pipeline (queryAsync, neural unavailable)',
			neural: options.neuralAvailable,
			run: async (store, query) => {
				const result = await store.queryAsync(query, EVAL_LIMIT);
				return { hits: result.hits, queryClass: result.queryClass };
			},
		},
		{
			id: 'full-no-neural',
			label: 'full pipeline, neural off',
			neural: false,
			run: async (store, query) => (await store.queryAsync(query, EVAL_LIMIT)).hits,
		},
		{
			id: 'lexical',
			label: 'lexical lanes fused (query(): no neural, no rerank)',
			neural: false,
			run: async (store, query) => store.query(query, EVAL_LIMIT).hits,
		},
		{
			id: 'lexical+rerank',
			label: 'lexical lanes + local rerank',
			neural: false,
			run: async (store, query) => mods.rerankHits(query, store.query(query, 16).hits, EVAL_LIMIT),
		},
		{
			id: 'lexical+neural',
			label: 'lexical + neural fused, no rerank',
			neural: true,
			run: async (store, query) => {
				const lexical = store.query(query, 16).hits;
				const neural = await neuralLane(store, query);
				return mods.reciprocalRankFusion([lexical, neural], EVAL_LIMIT);
			},
		},
		{
			id: 'lexical+neural+rerank',
			label: 'lexical + neural fused + local rerank',
			neural: true,
			run: async (store, query) => {
				const lexical = store.query(query, 16).hits;
				const neural = await neuralLane(store, query);
				return mods.rerankHits(query, mods.reciprocalRankFusion([lexical, neural], 16), EVAL_LIMIT);
			},
		},
	];
	for (const lane of LANES) {
		configs.push({
			id: `lane:${lane.id}`,
			label: `${lane.id} lane alone`,
			neural: false,
			run: async (store, query) => callLane(store, lane.method, query) ?? [],
		});
	}
	configs.push({
		id: 'lane:neural',
		label: 'neural lane alone',
		neural: true,
		run: async (store, query) => neuralLane(store, query),
	});
	if (process.env.TEENVA_RETRIEVAL_EVAL_STAGES === '1') {
		configs.push(...stageConfigs(mods), ...weightConfigs());
	}
	// Without an embedder the neural-only configs are left out, and `full` already runs with neural off.
	return options.neuralAvailable
		? configs
		: configs.filter(config => !config.neural && config.id !== 'full-no-neural' || config.id === 'full');
}

/** Whether an embedder answers within the timeout. Never throws. */
export async function probeEmbedder(mods: Modules, timeoutMs = 8_000): Promise<{ ok: boolean; note: string }> {
	if (process.env.TEENVA_RETRIEVAL_EVAL_NEURAL === '0') {
		return { ok: false, note: 'neural disabled by TEENVA_RETRIEVAL_EVAL_NEURAL=0' };
	}
	const embedder = mods.createEmbedder({ enabled: true });
	const timer = new Promise<number[][]>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs).unref());
	try {
		const out = await Promise.race([embedder.embed(['retrieval eval probe']), timer]);
		if (out.length > 0 && out[0].length === embedder.dims) {
			return { ok: true, note: `embedder reachable (${embedder.dims} dims)` };
		}
		return { ok: false, note: 'embedder returned no vector (Ollama down or model missing)' };
	} catch (error) {
		return { ok: false, note: `embedder unreachable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

export interface BuiltRepo {
	store: EvalStore;
	dir: string;
	fileCount: number;
	neuralFiles: number;
	neuralNote: string;
	cleanup(): void;
}

/**
 * Index a corpus into a store under a temp directory (or `TEENVA_RETRIEVAL_EVAL_STORE/<name>` to keep it between
 * runs; unchanged files are skipped and neural vectors are reused). With `neural`, chunks are embedded afterwards.
 */
export async function buildRepoStore(
	mods: Modules,
	name: string,
	files: readonly CorpusFile[],
	options: { neural: boolean; log?: (line: string) => void; neuralBudgetMs?: number },
): Promise<BuiltRepo> {
	const log = options.log ?? (() => undefined);
	const keep = process.env.TEENVA_RETRIEVAL_EVAL_STORE;
	let dir: string;
	if (keep) {
		dir = path.join(keep, name);
		mkdirSync(dir, { recursive: true });
	} else {
		dir = mkdtempSync(path.join(tmpdir(), `teenva-retrieval-${name}-`));
	}
	const disabled = mods.createEmbedder({ enabled: false });
	const store = mods.CodeIndexStore.openWorkspace(dir, disabled);
	// A fixed old mtime keeps the recency boost from rewarding whichever file was edited last.
	const mtimeMs = Date.UTC(2026, 0, 1);
	const known = new Set(store.listPaths());
	for (const file of files) {
		await store.upsertFileAsync(file.path, file.content, mtimeMs);
		known.delete(file.path);
	}
	store.reresolveImports?.();
	let neuralFiles = 0;
	let neuralNote = 'neural off';
	if (options.neural) {
		store.setEmbedder(mods.createEmbedder({ enabled: true }));
		const started = Date.now();
		const budget = options.neuralBudgetMs ?? Number(process.env.TEENVA_RETRIEVAL_EVAL_NEURAL_BUDGET_S || 3_600) * 1000;
		for (;;) {
			const done = await store.backfillNeural(25);
			neuralFiles += done;
			log(`  ${name}: embedded ${neuralFiles}/${files.length} files (${Math.round((Date.now() - started) / 1000)}s)`);
			if (done === 0) {
				break;
			}
			if (Date.now() - started > budget) {
				neuralNote = `neural partial: stopped after ${Math.round(budget / 1000)}s budget`;
				break;
			}
		}
		if (neuralNote === 'neural off') {
			neuralNote = `neural on, ${neuralFiles} files embedded this run`;
		}
	}
	return {
		store,
		dir,
		fileCount: store.fileCount(),
		neuralFiles,
		neuralNote,
		cleanup: () => {
			store.close();
			if (!keep) {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	};
}

export interface QuestionResult {
	question: RealQuestion;
	hits: EvalHit[];
	ms: number;
	/** Class the pipeline assigned, when the store reports one. */
	classified?: string;
}

export interface ConfigRun {
	config: AblationConfig;
	results: QuestionResult[];
}

export async function runConfig(
	mods: Modules,
	config: AblationConfig,
	store: EvalStore,
	questions: readonly RealQuestion[],
): Promise<ConfigRun> {
	store.setEmbedder(mods.createEmbedder({ enabled: config.neural }));
	const results: QuestionResult[] = [];
	for (const question of questions) {
		const started = performance.now();
		let hits: EvalHit[] = [];
		let classified: string | undefined;
		try {
			const out = await config.run(store, question.query);
			hits = Array.isArray(out) ? out : out.hits;
			classified = Array.isArray(out) ? undefined : out.queryClass;
		} catch {
			hits = [];
		}
		results.push({ question, hits, ms: performance.now() - started, classified });
	}
	return { config, results };
}

export function toJudged(question: RealQuestion): JudgedQuery {
	return { query: question.query, path: question.path, symbol: question.symbol, alsoPaths: question.alsoPaths, queryClass: question.class };
}

export function metricsFor(results: readonly QuestionResult[], filter?: (question: RealQuestion) => boolean): RankedMetrics {
	const rows = results
		.filter(row => !filter || filter(row.question))
		.map(row => ({ expected: toJudged(row.question), hits: row.hits }));
	return rankedMetrics(rows);
}

/** Symbol-level Recall@5 over the questions that name a symbol (path and symbol must both match). */
export function symbolRecall5(results: readonly QuestionResult[]): { hits: number; total: number } {
	const rows = results.filter(row => row.question.symbol);
	const hits = rows.filter(row => row.hits.slice(0, 5).some(hit => hitMatches(hit, toJudged(row.question)))).length;
	return { hits, total: rows.length };
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

function cell(value: number): string {
	return pct(value).padStart(6);
}

export interface RepoRun {
	repo: string;
	fileCount: number;
	neuralNote: string;
	runs: ConfigRun[];
}

/** Markdown tables: overall, by class (Recall@5 and MRR), by repo. */
export function formatTables(repoRuns: readonly RepoRun[]): string {
	if (repoRuns.length === 0) {
		return '(no repos)';
	}
	const configIds = repoRuns[0].runs.map(run => run.config.id);
	const lines: string[] = [];
	const merged = (id: string): QuestionResult[] => repoRuns.flatMap(repo => repo.runs.find(run => run.config.id === id)?.results ?? []);
	const label = (id: string): string => repoRuns[0].runs.find(run => run.config.id === id)?.config.label ?? id;
	const total = merged(configIds[0]).length;

	lines.push(`### Overall (${total} questions, ${repoRuns.map(repo => `${repo.repo}: ${repo.fileCount} files`).join(', ')})`, '');
	lines.push('| config | R@1 | R@3 | R@5 | R@10 | MRR | sym R@5 | ms/query |', '|---|---|---|---|---|---|---|---|');
	for (const id of configIds) {
		const results = merged(id);
		const metrics = metricsFor(results);
		const sym = symbolRecall5(results);
		const ms = results.reduce((sum, row) => sum + row.ms, 0) / Math.max(1, results.length);
		lines.push(`| ${label(id)} | ${pct(metrics.recall1)} | ${pct(metrics.recall3)} | ${pct(metrics.recall5)} | ${pct(metrics.recall10)} | ${metrics.mrr.toFixed(3)} | ${sym.hits}/${sym.total} | ${ms.toFixed(1)} |`);
	}

	for (const [title, pick] of [['Recall@5 by class', (m: RankedMetrics) => pct(m.recall5)], ['MRR by class', (m: RankedMetrics) => m.mrr.toFixed(3)]] as const) {
		lines.push('', `### ${title}`, '');
		const counts = QUERY_CLASSES.map(cls => merged(configIds[0]).filter(row => row.question.class === cls).length);
		lines.push(`| config | ${QUERY_CLASSES.map((cls, index) => `${cls} (${counts[index]})`).join(' | ')} |`, `|---|${QUERY_CLASSES.map(() => '---').join('|')}|`);
		for (const id of configIds) {
			const results = merged(id);
			lines.push(`| ${label(id)} | ${QUERY_CLASSES.map(cls => pick(metricsFor(results, question => question.class === cls))).join(' | ')} |`);
		}
	}

	lines.push('', '### By repo (Recall@5 / MRR)', '');
	lines.push(`| config | ${repoRuns.map(repo => `${repo.repo} (${repo.runs[0]?.results.length ?? 0})`).join(' | ')} |`, `|---|${repoRuns.map(() => '---').join('|')}|`);
	for (const id of configIds) {
		const cells = repoRuns.map(repo => {
			const metrics = metricsFor(repo.runs.find(run => run.config.id === id)?.results ?? []);
			return `${pct(metrics.recall5)} / ${metrics.mrr.toFixed(3)}`;
		});
		lines.push(`| ${label(id)} | ${cells.join(' | ')} |`);
	}
	lines.push('', ...repoRuns.map(repo => `- ${repo.repo}: ${repo.neuralNote}`));
	return lines.join('\n');
}

/** Questions the named config missed in the top 10, with what it returned first. Guides tuning. */
export function missReport(repoRuns: readonly RepoRun[], configId: string, maxRows = 60): string {
	const rows: string[] = [];
	for (const repo of repoRuns) {
		const run = repo.runs.find(item => item.config.id === configId);
		for (const row of run?.results ?? []) {
			const expected = toJudged(row.question);
			const rank = row.hits.findIndex(hit => hitMatches({ path: hit.path }, { ...expected, symbol: undefined }) || (expected.alsoPaths ?? []).includes(hit.path));
			if (rank === 0) {
				continue;
			}
			const first = row.hits[0] ? `${row.hits[0].path}${row.hits[0].symbol ? `#${row.hits[0].symbol}` : ''}` : '(no hits)';
			rows.push(`- [${row.question.class}] "${row.question.query}" expected ${row.question.path} rank ${rank < 0 ? '>10' : rank + 1}; first hit ${first}`);
		}
	}
	return rows.slice(0, maxRows).join('\n');
}

export function classAgreement(repoRuns: readonly RepoRun[], configId = 'full'): { known: number; agree: number; mismatches: string[] } | undefined {
	let known = 0;
	let agree = 0;
	const mismatches: string[] = [];
	for (const repo of repoRuns) {
		const run = repo.runs.find(item => item.config.id === configId);
		for (const row of run?.results ?? []) {
			if (!row.classified) {
				continue;
			}
			known++;
			if (row.classified === row.question.class) {
				agree++;
			} else {
				mismatches.push(`${row.question.class} -> ${row.classified}: ${row.question.query}`);
			}
		}
	}
	return known > 0 ? { known, agree, mismatches } : undefined;
}

export type { QueryClassLabel };
