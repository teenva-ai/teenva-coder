/**
 * Offline lane-weight sweep for the editor-local retrieval (`TEENVA_RETRIEVAL_EVAL_SWEEP=1`).
 *
 * Every lane runs once per question and its raw ranked list is cached (in memory, and in a JSON file with
 * `TEENVA_RETRIEVAL_SWEEP_CACHE`). Any weight table is then scored by fusing the cached lists with the production
 * fusion (`fuseLaneHits` in `store.ts`: lexical lanes with the class weights, then neural at `[1, weights.neural]`).
 * Coordinate descent runs per classified query class on the train split and reports the holdout split next to it.
 *
 * Out of scope offline: rerank, parent/related expansion, collapse and the per-file cap. The sweep scores the fused
 * ranking collapsed to files (first occurrence of each path); `verifyWeights` re-scores a weight table through the full
 * `queryAsync` pipeline.
 *
 * The pure part (scoring, descent, canary, formatting) takes the fusion function as an argument, so the unit tests need
 * no store and no Ollama.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rankedMetrics, type JudgedQuery, type RankedMetrics } from '../src/code-index/metrics.ts';
import type { CodeIndexHit, LaneHitLists, OrderContext } from '../src/code-index/store.ts';
import { EVAL_LIMIT, buildRepoStore, loadModules, probeEmbedder, type EvalStore } from './retrieval-ablation-lib.ts';
import { collectCorpus, repoAvailable, type CorpusFile, type RealQuestion, type RealQuestionSet } from './retrieval-corpus.ts';

export type Lane = 'path' | 'symbol' | 'fts' | 'hash' | 'graph' | 'ref' | 'neural';
export type Weights = Record<Lane, number>;
export type Split = 'train' | 'holdout';
export type SweepHit = CodeIndexHit;
export type LaneLists = LaneHitLists;
/** What a fuse step may need beyond the lane lists: the question's class and its cached ordering context (see `OrderContext`). */
export interface FuseContext {
	queryClass: string;
	order?: OrderContext;
}
export type SweepFuse = (lists: LaneLists, weights: Weights, limit: number, context?: FuseContext) => SweepHit[];

export const SWEEP_LANES: readonly Lane[] = ['path', 'symbol', 'fts', 'hash', 'graph', 'ref', 'neural'];
export const SWEEP_VALUES: readonly number[] = [0, 0.3, 0.5, 0.7, 1, 1.5, 2, 3];
export const SWEEP_CLASSES = ['identifier', 'path', 'error', 'usage', 'concept'] as const;
export const MAX_PASSES = 4;
/** Hit text is cut to this many characters in the cache. Ranks do not depend on the text. */
const CACHE_TEXT_CHARS = 160;
const EPS = 1e-9;

export interface SweepQuestion {
	id: string;
	repo: string;
	split: Split;
	/** Class the question set labels it with. */
	labelClass: string;
	/** Class the classifier assigns; this one selects the weight table in production. */
	queryClass: string;
	query: string;
	path: string;
	alsoPaths?: string[];
	lanes: LaneLists;
	/** Index lookups for the final ordering steps (usage ordering, exact-path pin), cached with the lanes. */
	order?: OrderContext;
}

export type WeightTables = Record<string, Weights>;

export function objective(metrics: RankedMetrics): number {
	return metrics.mrr + 0.5 * metrics.recall5;
}

export function distance(a: Weights, b: Weights): number {
	return SWEEP_LANES.reduce((sum, lane) => sum + Math.abs(a[lane] - b[lane]), 0);
}

export function allZero(weights: Weights): boolean {
	return SWEEP_LANES.every(lane => !(weights[lane] > 0));
}

export function formatWeights(weights: Weights): string {
	return SWEEP_LANES.map(lane => `${lane} ${weights[lane]}`).join(', ');
}

/** First occurrence of each path, in rank order: the fused chunk ranking at file level. */
export function toFileRanking(hits: readonly SweepHit[]): Array<{ path: string }> {
	const seen = new Set<string>();
	const files: Array<{ path: string }> = [];
	for (const hit of hits) {
		if (!seen.has(hit.path)) {
			seen.add(hit.path);
			files.push({ path: hit.path });
		}
	}
	return files;
}

function judged(question: SweepQuestion): JudgedQuery {
	return { query: question.query, path: question.path, alsoPaths: question.alsoPaths, queryClass: question.queryClass };
}

/** Fuse every question with `weights` and score the file-level ranking. */
export function scoreWeights(questions: readonly SweepQuestion[], weights: Weights, fuse: SweepFuse, limit = EVAL_LIMIT): RankedMetrics {
	return rankedMetrics(questions.map(question => ({
		expected: judged(question),
		hits: toFileRanking(fuse(question.lanes, weights, limit, contextOf(question))),
	})));
}

function contextOf(question: SweepQuestion): FuseContext {
	return { queryClass: question.queryClass, order: question.order };
}

/** Score every question with the table of its own classified class. */
export function scoreTables(questions: readonly SweepQuestion[], tables: WeightTables, fuse: SweepFuse, limit = EVAL_LIMIT): RankedMetrics {
	return rankedMetrics(questions.map(question => ({
		expected: judged(question),
		hits: toFileRanking(fuse(question.lanes, tables[question.queryClass], limit, contextOf(question))),
	})));
}

/**
 * The identifier-class canary. A candidate breaks it when Recall@5 on a split with questions falls below the baseline
 * (the baseline is 100% on the real set, so in practice: Recall@5 must stay at 100% on both splits).
 */
export function canaryBroken(baseline: Record<Split, RankedMetrics>, candidate: Record<Split, RankedMetrics>): string | undefined {
	for (const split of ['train', 'holdout'] as const) {
		if (baseline[split].count > 0 && candidate[split].recall5 < baseline[split].recall5 - EPS) {
			return `canary: identifier Recall@5 on ${split} ${(candidate[split].recall5 * 100).toFixed(1)}% < ${(baseline[split].recall5 * 100).toFixed(1)}%`;
		}
	}
	return undefined;
}

export interface CandidateRecord {
	class: string;
	pass: number;
	lane: Lane;
	value: number;
	weights: Weights;
	train: RankedMetrics;
	holdout: RankedMetrics;
	objective: number;
	/** Why it was not eligible (all-zero table, canary). */
	rejected?: string;
	accepted: boolean;
}

export interface StepRecord {
	class: string;
	pass: number;
	lane: Lane;
	from: number;
	to: number;
	weights: Weights;
	train: RankedMetrics;
	holdout: RankedMetrics;
	trainObjective: number;
	holdoutObjective: number;
}

export interface DescentResult {
	class: string;
	start: Weights;
	proposed: Weights;
	before: Record<Split, RankedMetrics>;
	after: Record<Split, RankedMetrics>;
	steps: StepRecord[];
	candidates: CandidateRecord[];
	passes: number;
	canary: boolean;
}

export interface DescentOptions {
	class: string;
	start: Weights;
	train: readonly SweepQuestion[];
	holdout: readonly SweepQuestion[];
	fuse: SweepFuse;
	/** Lanes to try. Leave `neural` out when no neural lists were collected. */
	lanes?: readonly Lane[];
	values?: readonly number[];
	maxPasses?: number;
	limit?: number;
	/** Reject candidates that lower Recall@5 on either split (the identifier class). Defaults to `class === 'identifier'`. */
	canary?: boolean;
}

/**
 * Coordinate descent on one class. For each lane, try every grid value; take the best candidate whose TRAIN objective
 * (MRR + 0.5 * Recall@5) beats the current one (ties: smaller distance from the start weights). Never an all-zero table.
 * Repeats until a pass changes nothing, at most `maxPasses` passes.
 */
export function coordinateDescent(options: DescentOptions): DescentResult {
	const { fuse, train, holdout } = options;
	const limit = options.limit ?? EVAL_LIMIT;
	const lanes = options.lanes ?? SWEEP_LANES;
	const values = options.values ?? SWEEP_VALUES;
	const maxPasses = options.maxPasses ?? MAX_PASSES;
	const canary = options.canary ?? options.class === 'identifier';
	const both = (weights: Weights): Record<Split, RankedMetrics> => ({
		train: scoreWeights(train, weights, fuse, limit),
		holdout: scoreWeights(holdout, weights, fuse, limit),
	});
	const start = { ...options.start };
	const before = both(start);
	let current = { ...start };
	let currentMetrics = before;
	const steps: StepRecord[] = [];
	const candidates: CandidateRecord[] = [];
	let passes = 0;
	for (let pass = 1; pass <= maxPasses; pass++) {
		passes = pass;
		let changed = false;
		for (const lane of lanes) {
			const currentObjective = objective(currentMetrics.train);
			let best: { record: CandidateRecord; metrics: Record<Split, RankedMetrics> } | undefined;
			const pending: CandidateRecord[] = [];
			for (const value of values) {
				if (value === current[lane]) {
					continue;
				}
				const weights = { ...current, [lane]: value };
				const metrics = both(weights);
				const record: CandidateRecord = {
					class: options.class,
					pass,
					lane,
					value,
					weights,
					train: metrics.train,
					holdout: metrics.holdout,
					objective: objective(metrics.train),
					accepted: false,
				};
				pending.push(record);
				if (allZero(weights)) {
					record.rejected = 'all-zero table';
					continue;
				}
				if (canary) {
					const broken = canaryBroken(before, metrics);
					if (broken) {
						record.rejected = broken;
						continue;
					}
				}
				if (record.objective <= currentObjective + EPS) {
					continue;
				}
				if (!best
					|| record.objective > best.record.objective + EPS
					|| (Math.abs(record.objective - best.record.objective) <= EPS && distance(weights, start) < distance(best.record.weights, start))) {
					best = { record, metrics };
				}
			}
			candidates.push(...pending);
			if (best) {
				best.record.accepted = true;
				steps.push({
					class: options.class,
					pass,
					lane,
					from: current[lane],
					to: best.record.value,
					weights: best.record.weights,
					train: best.metrics.train,
					holdout: best.metrics.holdout,
					trainObjective: objective(best.metrics.train),
					holdoutObjective: objective(best.metrics.holdout),
				});
				current = { ...best.record.weights };
				currentMetrics = best.metrics;
				changed = true;
			}
		}
		if (!changed) {
			break;
		}
	}
	return { class: options.class, start, proposed: current, before, after: currentMetrics, steps, candidates, passes, canary };
}

export interface SweepResult {
	classes: DescentResult[];
	/** All questions, each with the table of its class: before and after, per split. */
	overall: { before: Record<Split, RankedMetrics>; after: Record<Split, RankedMetrics> };
	current: WeightTables;
	proposed: WeightTables;
}

/** Descent per classified class. `startTables` holds the current weights per class. */
export function runSweep(
	questions: readonly SweepQuestion[],
	startTables: WeightTables,
	fuse: SweepFuse,
	options: { neural: boolean; classes?: readonly string[]; maxPasses?: number; values?: readonly number[]; limit?: number },
): SweepResult {
	const lanes = options.neural ? SWEEP_LANES : SWEEP_LANES.filter(lane => lane !== 'neural');
	const wanted = options.classes ?? SWEEP_CLASSES;
	const classes: DescentResult[] = [];
	const proposed: WeightTables = { ...startTables };
	for (const cls of wanted) {
		if (!startTables[cls]) {
			continue;
		}
		const mine = questions.filter(question => question.queryClass === cls);
		classes.push(coordinateDescent({
			class: cls,
			start: startTables[cls],
			train: mine.filter(question => question.split === 'train'),
			holdout: mine.filter(question => question.split === 'holdout'),
			fuse,
			lanes,
			values: options.values,
			maxPasses: options.maxPasses,
			limit: options.limit,
		}));
		proposed[cls] = classes[classes.length - 1].proposed;
	}
	const split = (which: Split): SweepQuestion[] => questions.filter(question => question.split === which);
	const limit = options.limit ?? EVAL_LIMIT;
	return {
		classes,
		overall: {
			before: { train: scoreTables(split('train'), startTables, fuse, limit), holdout: scoreTables(split('holdout'), startTables, fuse, limit) },
			after: { train: scoreTables(split('train'), proposed, fuse, limit), holdout: scoreTables(split('holdout'), proposed, fuse, limit) },
		},
		current: startTables,
		proposed,
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------------------------

const pct = (value: number): string => `${(value * 100).toFixed(1)}`;
const pair = (before: number, after: number): string => (Math.abs(before - after) < 1e-12 ? pct(before) : `${pct(before)} -> ${pct(after)}`);
const mrrPair = (before: number, after: number): string => (Math.abs(before - after) < 1e-12 ? before.toFixed(3) : `${before.toFixed(3)} -> ${after.toFixed(3)}`);

function metricsRow(label: string, split: Split, before: RankedMetrics, after: RankedMetrics): string {
	if (before.count === 0) {
		return `| ${label} | ${split} | 0 | - | - | - | - |`;
	}
	return `| ${label} | ${split} | ${before.count} | ${pair(before.recall1, after.recall1)} | ${pair(before.recall5, after.recall5)} | ${pair(before.recall10, after.recall10)} | ${mrrPair(before.mrr, after.mrr)} |`;
}

export function formatSweepReport(result: SweepResult, meta: { neural: boolean; note?: string }): string {
	const lines: string[] = [];
	lines.push(`### Lane-weight sweep (${meta.neural ? 'neural on' : 'neural off'}; file-level fused ranking, no rerank/expansion/collapse)`, '');
	if (meta.note) {
		lines.push(meta.note, '');
	}
	lines.push('#### Weights (current -> proposed)', '', '| class | current | proposed |', '|---|---|---|');
	for (const item of result.classes) {
		const changed = SWEEP_LANES.filter(lane => item.start[lane] !== item.proposed[lane]);
		const proposed = changed.length === 0 ? '(unchanged)' : SWEEP_LANES.map(lane => (item.start[lane] === item.proposed[lane] ? `${lane} ${item.proposed[lane]}` : `**${lane} ${item.start[lane]} -> ${item.proposed[lane]}**`)).join(', ');
		lines.push(`| ${item.class} | ${formatWeights(item.start)} | ${proposed} |`);
	}
	lines.push('', '#### Metrics before -> after (percent; MRR 0-1)', '', '| class | split | n | R@1 | R@5 | R@10 | MRR |', '|---|---|---|---|---|---|---|');
	for (const item of result.classes) {
		lines.push(metricsRow(item.class, 'train', item.before.train, item.after.train), metricsRow(item.class, 'holdout', item.before.holdout, item.after.holdout));
	}
	lines.push(metricsRow('ALL', 'train', result.overall.before.train, result.overall.after.train), metricsRow('ALL', 'holdout', result.overall.before.holdout, result.overall.after.holdout));
	const steps = result.classes.flatMap(item => item.steps);
	lines.push('', '#### Accepted steps (train objective = MRR + 0.5 * R@5; holdout shown for information, never used to choose)', '');
	if (steps.length === 0) {
		lines.push('(none: no single-lane change improved the train objective)');
	} else {
		lines.push('| class | pass | lane | from -> to | train R@1/R@5/R@10 MRR | holdout R@1/R@5/R@10 MRR |', '|---|---|---|---|---|---|');
		const cell = (m: RankedMetrics): string => `${pct(m.recall1)}/${pct(m.recall5)}/${pct(m.recall10)} ${m.mrr.toFixed(3)}`;
		for (const step of steps) {
			lines.push(`| ${step.class} | ${step.pass} | ${step.lane} | ${step.from} -> ${step.to} | ${cell(step.train)} | ${step.holdout.count > 0 ? cell(step.holdout) : '(no holdout)'} |`);
		}
	}
	const identifier = result.classes.find(item => item.class === 'identifier');
	if (identifier) {
		const rejected = identifier.candidates.filter(candidate => candidate.rejected?.startsWith('canary')).length;
		lines.push('', `Identifier canary: Recall@5 train ${pct(identifier.after.train.recall5)}%, holdout ${identifier.after.holdout.count > 0 ? `${pct(identifier.after.holdout.recall5)}%` : 'n/a (no holdout questions)'}; ${rejected} candidate(s) rejected by it.`);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Lane collection (store side)
// ---------------------------------------------------------------------------------------------------------------

export interface SweepModules {
	base: Awaited<ReturnType<typeof loadModules>>;
	classifyQuery(text: string): { class: string };
	queryLooksLikeQuestion(text: string): boolean;
	resolveLaneWeights(cls: string): Weights;
	/** Production fusion followed by the production final ordering (`applyOrderContext`) when the question has a context. */
	fuseLaneHits: SweepFuse;
	/** The same fusion without the final ordering steps. */
	fuseOnly: SweepFuse;
}

export async function loadSweepModules(srcDir = process.env.TEENVA_RETRIEVAL_SRC || path.join(import.meta.dirname, '../src')): Promise<SweepModules> {
	const base = await loadModules(srcDir);
	const load = async (rel: string): Promise<Record<string, unknown>> => import(pathToFileURL(path.join(srcDir, rel)).href) as Promise<Record<string, unknown>>;
	const queryClass = await load('code-index/query-class.ts');
	const search = await load('search-index.ts');
	const store = await load('code-index/store.ts');
	if (typeof store.fuseLaneHits !== 'function') {
		throw new Error(`${srcDir}/code-index/store.ts has no fuseLaneHits export; the sweep needs the current source`);
	}
	const fuseOnly = store.fuseLaneHits as SweepFuse;
	const applyOrderContext = store.applyOrderContext as ((hits: SweepHit[], context: OrderContext, classified: { class: string }) => SweepHit[]) | undefined;
	// TEENVA_RETRIEVAL_SWEEP_ORDER=off scores the fusion alone (the old sweep objective).
	const ordered = typeof applyOrderContext === 'function' && process.env.TEENVA_RETRIEVAL_SWEEP_ORDER !== 'off';
	const fuseLaneHits: SweepFuse = (lists, weights, limit, context) => {
		const fused = fuseOnly(lists, weights, limit);
		return ordered && context?.order ? applyOrderContext(fused, context.order, { class: context.queryClass }) : fused;
	};
	return {
		base,
		classifyQuery: queryClass.classifyQuery as SweepModules['classifyQuery'],
		queryLooksLikeQuestion: search.queryLooksLikeQuestion as SweepModules['queryLooksLikeQuestion'],
		resolveLaneWeights: queryClass.resolveLaneWeights as SweepModules['resolveLaneWeights'],
		fuseLaneHits,
		fuseOnly,
	};
}

const asCall = (store: EvalStore, name: string, ...args: unknown[]): unknown => (store[name] as (...a: unknown[]) => unknown).apply(store, args);

/**
 * Run the classifier and every lane once, with the same arguments `queryAsync` gives them (`EVAL_LIMIT` as the
 * caller's limit: lexical lanes get `max(2 * limit, 16)` hits, neural gets `max(limit, 8)`). Lanes run regardless of
 * their weight, because the sweep changes the weights; the hash lane keeps its production gate (question-like or concept).
 */
export async function collectLanes(
	mods: SweepModules,
	store: EvalStore,
	query: string,
	options: { neural: boolean; limit?: number },
): Promise<{ queryClass: string; lanes: LaneLists; neuralOk: boolean; order?: OrderContext }> {
	const text = query.trim();
	const limit = options.limit ?? EVAL_LIMIT;
	const perLane = Math.max(Math.max(limit * 2, 16), 8);
	const classified = mods.classifyQuery(text);
	const hits = (name: string, ...args: unknown[]): SweepHit[] => asCall(store, name, text, perLane, ...args) as SweepHit[];
	const lanes: LaneLists = {
		path: hits('queryPaths', classified),
		symbol: hits('querySymbols', classified),
		fts: hits('queryFts', classified),
		hash: mods.queryLooksLikeQuestion(text) || classified.class === 'concept' ? hits('queryHash') : [],
		graph: hits('queryGraph', classified),
		ref: hits('queryRefs', classified),
	};
	let neuralOk = false;
	if (options.neural) {
		try {
			lanes.neural = await asCall(store, 'queryNeural', text, Math.max(limit, 8)) as SweepHit[];
			neuralOk = true;
		} catch {
			lanes.neural = [];
		}
	}
	let order: OrderContext | undefined;
	if (typeof store.orderingContext === 'function') {
		try {
			order = asCall(store, 'orderingContext', text, classified) as OrderContext;
		} catch {
			order = undefined;
		}
	}
	return { queryClass: classified.class, lanes, neuralOk, order };
}

// ---------------------------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------------------------

interface CacheEntry {
	query: string;
	queryClass: string;
	lanes: LaneLists;
	/** Ordering context (usage definitions and referencing files, exact path matches), see `OrderContext`. */
	order?: OrderContext;
	/** True once the neural list for this question has been computed (an empty list is a valid result). */
	neuralDone?: boolean;
}

interface CacheRepo {
	fingerprint: string;
	files: number;
	questions: Record<string, CacheEntry>;
}

export interface SweepCache {
	version: 2;
	repos: Record<string, CacheRepo>;
}

export const CACHE_VERSION = 2;

export function emptyCache(): SweepCache {
	return { version: CACHE_VERSION, repos: {} };
}

export function loadCache(file: string | undefined): SweepCache {
	if (!file || !existsSync(file)) {
		return emptyCache();
	}
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as SweepCache;
		return parsed && parsed.version === CACHE_VERSION && parsed.repos ? parsed : emptyCache();
	} catch {
		return emptyCache();
	}
}

function saveCache(file: string | undefined, cache: SweepCache): void {
	if (file) {
		writeFileSync(file, JSON.stringify(cache));
	}
}

/** Changes whenever a corpus file is added, removed or edited (or the code under test, via `salt`), so a stale cache is never reused. */
export function corpusFingerprint(files: readonly CorpusFile[], salt: string): string {
	const hash = createHash('sha1');
	hash.update(salt);
	for (const file of files) {
		hash.update(`\0${file.path}\0${file.content.length}\0`);
		hash.update(file.content);
	}
	return hash.digest('hex');
}

/**
 * Hash of the retrieval source (`code-index/*.ts` and `search-index.ts`): lane lists depend on the extractor, the lanes
 * and the classifier, so a cache written by other code must not be reused. `TEENVA_RETRIEVAL_SWEEP_CACHE_TRUST=1` skips it.
 */
export function sourceFingerprint(srcDir: string): string {
	if (process.env.TEENVA_RETRIEVAL_SWEEP_CACHE_TRUST === '1') {
		return 'trusted';
	}
	const hash = createHash('sha1');
	const dir = path.join(srcDir, 'code-index');
	const names = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.ts')).sort() : [];
	for (const name of names) {
		hash.update(`\0${name}\0`);
		hash.update(readFileSync(path.join(dir, name)));
	}
	const search = path.join(srcDir, 'search-index.ts');
	if (existsSync(search)) {
		hash.update(readFileSync(search));
	}
	return hash.digest('hex');
}

function trimHits(hits: readonly SweepHit[] | undefined): SweepHit[] {
	return (hits ?? []).map(hit => ({ ...hit, text: hit.text.length > CACHE_TEXT_CHARS ? hit.text.slice(0, CACHE_TEXT_CHARS) : hit.text }));
}

export function splitOf(question: { split?: string }): Split {
	return question.split === 'holdout' ? 'holdout' : 'train';
}

export interface CollectOptions {
	neural: boolean;
	cacheFile?: string;
	repos?: readonly string[];
	log: (line: string) => void;
}

export interface CollectResult {
	questions: SweepQuestion[];
	neural: boolean;
	neuralNotes: string[];
	cacheHits: number;
	laneRuns: number;
	skippedRepos: string[];
}

/**
 * Lane lists for every question, per repo. A repo whose questions are all in the cache (same corpus fingerprint, and a
 * neural list when neural is wanted) is not indexed at all. Otherwise its store is built (reusing
 * `TEENVA_RETRIEVAL_EVAL_STORE`, so neural vectors are not re-embedded) and only the missing questions run their lanes.
 */
export async function collectSweepQuestions(mods: SweepModules, set: RealQuestionSet, options: CollectOptions): Promise<CollectResult> {
	const cache = loadCache(options.cacheFile);
	const wanted = options.repos ?? Object.keys(set.repos);
	const out: SweepQuestion[] = [];
	const neuralNotes: string[] = [];
	const skippedRepos: string[] = [];
	let cacheHits = 0;
	let laneRuns = 0;
	for (const repoName of wanted) {
		const spec = set.repos[repoName];
		const questions = set.questions.filter(question => question.repo === repoName);
		if (!spec || !repoAvailable(spec)) {
			options.log(`retrieval-sweep: repo ${repoName} not available, skipped`);
			skippedRepos.push(repoName);
			continue;
		}
		if (questions.length === 0) {
			continue;
		}
		const files = collectCorpus(spec);
		const fingerprint = corpusFingerprint(files, sourceFingerprint(mods.base.srcDir));
		let cached = cache.repos[repoName];
		if (!cached || cached.fingerprint !== fingerprint) {
			cached = { fingerprint, files: files.length, questions: {} };
			cache.repos[repoName] = cached;
		}
		const covered = (question: RealQuestion): boolean => {
			const entry = cached.questions[question.id];
			return !!entry && entry.query === question.query && (!options.neural || entry.neuralDone === true);
		};
		const missing = questions.filter(question => !covered(question));
		cacheHits += questions.length - missing.length;
		if (missing.length > 0) {
			options.log(`retrieval-sweep: ${repoName}: indexing ${files.length} files, running lanes for ${missing.length}/${questions.length} questions`);
			const built = await buildRepoStore(mods.base, repoName, files, { neural: options.neural, log: options.log });
			neuralNotes.push(`${repoName}: ${built.neuralNote}`);
			try {
				for (const question of missing) {
					const previous = cached.questions[question.id];
					const run = await collectLanes(mods, built.store, question.query, { neural: options.neural });
					laneRuns++;
					const lanes: LaneLists = {
						path: trimHits(run.lanes.path), symbol: trimHits(run.lanes.symbol), fts: trimHits(run.lanes.fts),
						hash: trimHits(run.lanes.hash), graph: trimHits(run.lanes.graph), ref: trimHits(run.lanes.ref),
					};
					if (options.neural && run.neuralOk) {
						lanes.neural = trimHits(run.lanes.neural);
					} else if (previous?.lanes.neural && previous.query === question.query) {
						lanes.neural = previous.lanes.neural;
					}
					cached.questions[question.id] = {
						query: question.query,
						queryClass: run.queryClass,
						lanes,
						order: run.order ?? previous?.order,
						neuralDone: (options.neural && run.neuralOk) || (previous?.neuralDone === true && previous.query === question.query),
					};
				}
			} finally {
				built.cleanup();
			}
			saveCache(options.cacheFile, cache);
		} else {
			options.log(`retrieval-sweep: ${repoName}: all ${questions.length} questions served from the cache (no indexing)`);
			neuralNotes.push(`${repoName}: ${options.neural ? 'neural lists from the cache' : 'neural off'}`);
		}
		for (const question of questions) {
			const entry = cached.questions[question.id];
			const lanes = { ...entry.lanes };
			if (!options.neural) {
				delete lanes.neural;
			}
			out.push({
				id: question.id,
				repo: repoName,
				split: splitOf(question as { split?: string }),
				labelClass: question.class,
				queryClass: entry.queryClass,
				query: question.query,
				path: question.path,
				alsoPaths: question.alsoPaths,
				lanes,
				order: entry.order,
			});
		}
	}
	return { questions: out, neural: options.neural, neuralNotes, cacheHits, laneRuns, skippedRepos };
}

/** Wire the neural switch: honours `TEENVA_RETRIEVAL_EVAL_NEURAL=0` and probes Ollama otherwise. */
export async function resolveNeural(mods: SweepModules): Promise<{ ok: boolean; note: string }> {
	return probeEmbedder(mods.base);
}

// ---------------------------------------------------------------------------------------------------------------
// Verify through the full pipeline
// ---------------------------------------------------------------------------------------------------------------

export interface VerifyRow {
	class: string;
	split: Split;
	before: RankedMetrics;
	after: RankedMetrics;
}

/**
 * Re-score a weight table through the full `queryAsync` (expansion, rerank, collapse, per-file cap) for the current
 * weights and the proposed ones. Needs the stores, so it re-opens them like the ablation harness does.
 */
export async function verifyWeights(
	mods: SweepModules,
	set: RealQuestionSet,
	proposed: WeightTables,
	options: { neural: boolean; repos?: readonly string[]; classes?: readonly string[]; log: (line: string) => void },
): Promise<{ rows: VerifyRow[]; overall: Record<Split, { before: RankedMetrics; after: RankedMetrics }> }> {
	type Scored = { question: RealQuestion; split: Split; queryClass: string; before: string[]; after: string[] };
	const scored: Scored[] = [];
	const overrides = Object.fromEntries(Object.entries(proposed).filter(([cls]) => !options.classes || options.classes.includes(cls)));
	for (const repoName of options.repos ?? Object.keys(set.repos)) {
		const spec = set.repos[repoName];
		const questions = set.questions.filter(question => question.repo === repoName);
		if (!spec || !repoAvailable(spec) || questions.length === 0) {
			continue;
		}
		const built = await buildRepoStore(mods.base, repoName, collectCorpus(spec), { neural: options.neural, log: options.log });
		try {
			built.store.setEmbedder(mods.base.createEmbedder({ enabled: options.neural }));
			for (const question of questions) {
				const before = await built.store.queryAsync(question.query, EVAL_LIMIT);
				// A flat table (lane names as keys) for the class the query was assigned: the nested form is ambiguous for
				// the `path` class, because `path` is also a lane name (`isFlatOverrides` in query-class.ts).
				const table = overrides[before.queryClass ?? ''];
				const after = table ? await built.store.queryAsync(question.query, EVAL_LIMIT, { laneWeights: table }) : before;
				scored.push({
					question,
					split: splitOf(question as { split?: string }),
					queryClass: before.queryClass ?? question.class,
					before: before.hits.map(hit => hit.path),
					after: after.hits.map(hit => hit.path),
				});
			}
		} finally {
			built.cleanup();
		}
	}
	const metrics = (rows: Scored[], pick: 'before' | 'after'): RankedMetrics => rankedMetrics(rows.map(row => ({
		expected: { query: row.question.query, path: row.question.path, alsoPaths: row.question.alsoPaths },
		hits: toFileRanking(row[pick].map(file => ({ path: file }) as SweepHit)),
	})));
	const rows: VerifyRow[] = [];
	for (const cls of SWEEP_CLASSES) {
		for (const split of ['train', 'holdout'] as const) {
			const mine = scored.filter(row => row.queryClass === cls && row.split === split);
			rows.push({ class: cls, split, before: metrics(mine, 'before'), after: metrics(mine, 'after') });
		}
	}
	const overall = {
		train: { before: metrics(scored.filter(row => row.split === 'train'), 'before'), after: metrics(scored.filter(row => row.split === 'train'), 'after') },
		holdout: { before: metrics(scored.filter(row => row.split === 'holdout'), 'before'), after: metrics(scored.filter(row => row.split === 'holdout'), 'after') },
	};
	return { rows, overall };
}

export function formatVerify(verify: Awaited<ReturnType<typeof verifyWeights>>): string {
	const lines = ['### Verify: full queryAsync pipeline, current vs proposed weights', '', '| class | split | n | R@1 | R@5 | R@10 | MRR |', '|---|---|---|---|---|---|---|'];
	for (const row of verify.rows) {
		if (row.before.count > 0) {
			lines.push(metricsRow(row.class, row.split, row.before, row.after));
		}
	}
	lines.push(metricsRow('ALL', 'train', verify.overall.train.before, verify.overall.train.after), metricsRow('ALL', 'holdout', verify.overall.holdout.before, verify.overall.holdout.after));
	return lines.join('\n');
}

/** Everything the JSON file carries: the report data plus every evaluated candidate, so runs can be diffed. */
export function sweepPayload(result: SweepResult, meta: Record<string, unknown>, verify?: Awaited<ReturnType<typeof verifyWeights>>): Record<string, unknown> {
	return {
		meta,
		current: result.current,
		proposed: result.proposed,
		overall: result.overall,
		classes: result.classes.map(item => ({
			class: item.class,
			start: item.start,
			proposed: item.proposed,
			before: item.before,
			after: item.after,
			passes: item.passes,
			canary: item.canary,
			steps: item.steps,
			candidates: item.candidates,
		})),
		verify,
	};
}
