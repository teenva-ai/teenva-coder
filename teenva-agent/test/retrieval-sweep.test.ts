/**
 * Lane-weight sweep (editor side). See `retrieval-sweep-lib.ts`.
 *
 *   Fast (always, part of `node --test test/*.test.ts`): fusion with weights, coordinate descent, the identifier
 *   canary and the lane cache, on tiny synthetic lanes (no Ollama, no real repos), plus a check on the where-is fixture that
 *   the sweep's fusion equals what the store fuses.
 *
 *   Heavy (on demand):
 *
 *     TEENVA_RETRIEVAL_EVAL_SWEEP=1 node --experimental-strip-types test/retrieval-sweep.test.ts
 *     npm run retrieval:sweep
 *
 *   Knobs (all optional; the ablation harness knobs also apply):
 *     TEENVA_RETRIEVAL_EVAL_NEURAL=0          neural lane excluded (no Ollama needed)
 *     TEENVA_RETRIEVAL_EVAL_STORE=<dir>       keep the indexes and neural vectors between runs (no re-embedding)
 *     TEENVA_RETRIEVAL_REPO_ROOTS=editor=/dir,backend=/dir   score a frozen copy of the repos
 *     TEENVA_RETRIEVAL_EVAL_REPOS=editor,backend,web   which repos to use
 *     TEENVA_RETRIEVAL_SWEEP_CACHE=<file.json>   cache of every lane's ranked list per question; reruns skip lane work
 *     TEENVA_RETRIEVAL_SWEEP_OUT=<file.json>     proposed weights, before/after numbers and every evaluated candidate
 *     TEENVA_RETRIEVAL_SWEEP_CLASSES=concept,error   only sweep these classes
 *     TEENVA_RETRIEVAL_SWEEP_VERIFY=1         re-score current vs proposed weights through the full queryAsync pipeline
 *     TEENVA_RETRIEVAL_SRC=<dir>              use another copy of src/ (it must have the `fuseLaneHits` export)
 *
 * Does not change `LANE_WEIGHTS`; it only proposes.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { LANE_WEIGHTS, resolveLaneWeights } from '../src/code-index/query-class.ts';
import { applyOrderContext, fuseLaneHits, type CodeIndexHit } from '../src/code-index/store.ts';
import { buildRepoStore } from './retrieval-ablation-lib.ts';
import {
	SWEEP_LANES,
	canaryBroken,
	collectLanes,
	collectSweepQuestions,
	coordinateDescent,
	corpusFingerprint,
	distance,
	formatSweepReport,
	formatVerify,
	objective,
	loadSweepModules,
	resolveNeural,
	runSweep,
	scoreWeights,
	sweepPayload,
	toFileRanking,
	verifyWeights,
	type LaneLists,
	type SweepQuestion,
	type Weights,
	type WeightTables,
} from './retrieval-sweep-lib.ts';
import { loadRealQuestionSet } from './retrieval-corpus.ts';

const HEAVY = process.env.TEENVA_RETRIEVAL_EVAL_SWEEP === '1';
const fixtureRoot = path.join(import.meta.dirname, 'fixtures/where-is');

function out(text: string): void {
	process.stdout.write(`${text}\n`);
}

function hit(file: string, line = 1, lane: CodeIndexHit['lane'] = 'fts'): CodeIndexHit {
	return { path: file, symbol: `s${line}`, startLine: line, text: `text of ${file}`, lane, score: 1 };
}

const ZERO: Weights = { path: 0, symbol: 0, fts: 0, hash: 0, graph: 0, ref: 0, neural: 0 };
const w = (patch: Partial<Weights>): Weights => ({ ...ZERO, ...patch });

function question(id: string, queryClass: string, split: 'train' | 'holdout', expected: string, lanes: LaneLists): SweepQuestion {
	return { id, repo: 'r', split, labelClass: queryClass, queryClass, query: id, path: expected, lanes };
}

describe('sweep fusion with weights', () => {
	it('is the production fusion: weights decide which lane leads, zero drops a lane', () => {
		const lanes: LaneLists = { fts: [hit('a.ts'), hit('b.ts')], symbol: [hit('c.ts'), hit('d.ts')] };
		assert.deepEqual(toFileRanking(fuseLaneHits(lanes, w({ fts: 1, symbol: 1 }), 10)).map(row => row.path), ['a.ts', 'c.ts', 'b.ts', 'd.ts']);
		assert.deepEqual(toFileRanking(fuseLaneHits(lanes, w({ fts: 1, symbol: 3 }), 10)).map(row => row.path), ['c.ts', 'd.ts', 'a.ts', 'b.ts']);
		assert.deepEqual(toFileRanking(fuseLaneHits(lanes, w({ fts: 1 }), 10)).map(row => row.path), ['a.ts', 'b.ts']);
	});

	it('fuses neural on top of the lexical result at [1, neural] and ignores it at weight 0', () => {
		const lanes: LaneLists = { fts: [hit('a.ts'), hit('b.ts')], neural: [hit('n.ts', 1, 'neural')] };
		assert.deepEqual(toFileRanking(fuseLaneHits(lanes, w({ fts: 1, neural: 0 }), 10)).map(row => row.path), ['a.ts', 'b.ts']);
		const heavy = toFileRanking(fuseLaneHits(lanes, w({ fts: 1, neural: 3 }), 10)).map(row => row.path);
		assert.equal(heavy[0], 'n.ts');
	});

	it('scores the file-level ranking and counts a file once', () => {
		const lanes: LaneLists = { fts: [hit('a.ts', 1), hit('a.ts', 9), hit('b.ts')] };
		assert.deepEqual(toFileRanking(fuseLaneHits(lanes, w({ fts: 1 }), 10)).map(row => row.path), ['a.ts', 'b.ts']);
		const metrics = scoreWeights([question('q', 'concept', 'train', 'b.ts', lanes)], w({ fts: 1 }), fuseLaneHits);
		assert.equal(metrics.recall1, 0);
		assert.equal(metrics.recall5, 1);
		assert.equal(metrics.mrr, 0.5);
	});
});

describe('sweep applies the production ordering steps', () => {
	const span = (file: string, start: number, end: number, lane: CodeIndexHit['lane'] = 'symbol'): CodeIndexHit =>
		({ path: file, symbol: `s${start}`, startLine: start, endLine: end, text: file, lane, score: 1 });

	it('usage: the definition moves behind the call sites, the same as queryAsync does (applyOrderContext)', () => {
		const lanes: LaneLists = { symbol: [span('def.ts', 1, 9)], ref: [span('def.ts', 1, 9, 'ref'), span('call-a.ts', 4, 4, 'ref'), span('call-b.ts', 7, 7, 'ref')] };
		const order = { usage: { definitions: [{ path: 'def.ts', start: 1, end: 9 }], referencing: ['call-a.ts', 'call-b.ts', 'def.ts'] } };
		const weights = w({ symbol: 2, ref: 3 });
		const plain = toFileRanking(fuseLaneHits(lanes, weights, 10)).map(row => row.path);
		assert.equal(plain[0], 'def.ts', 'fusion alone ranks the definition first');
		const ordered = toFileRanking(applyOrderContext(fuseLaneHits(lanes, weights, 10), order, { class: 'usage' } as never)).map(row => row.path);
		assert.deepEqual(ordered, ['call-a.ts', 'call-b.ts', 'def.ts']);
		// Through the sweep's own fuse: with a context the order applies, without one it does not, and other classes are untouched.
		const q = (queryClass: string, withOrder: boolean): SweepQuestion => ({ ...question('u', queryClass, 'train', 'call-a.ts', lanes), order: withOrder ? order : undefined });
		assert.equal(scoreWeights([q('usage', true)], weights, (l, wt, n, ctx) => (ctx?.order ? applyOrderContext(fuseLaneHits(l, wt, n), ctx.order, { class: ctx.queryClass } as never) : fuseLaneHits(l, wt, n))).mrr, 1);
		assert.equal(scoreWeights([q('usage', false)], weights, fuseLaneHits).mrr, 0.5);
		assert.deepEqual(toFileRanking(applyOrderContext(fuseLaneHits(lanes, weights, 10), order, { class: 'concept' } as never)).map(row => row.path), plain);
	});

	it('path: the file the query names is pinned to rank 1 when it matches exactly', () => {
		const lanes: LaneLists = { fts: [hit('codingAgentPlanGuard.ts'), hit('plan-guard.ts')] };
		const out = applyOrderContext(fuseLaneHits(lanes, w({ fts: 1 }), 10), { exact: ['plan-guard.ts'] }, { class: 'path' } as never);
		assert.equal(out[0].path, 'plan-guard.ts');
		const many = applyOrderContext(fuseLaneHits(lanes, w({ fts: 1 }), 10), { exact: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] }, { class: 'path' } as never);
		assert.equal(many[0].path, 'codingAgentPlanGuard.ts', 'a pin on five files says nothing and is skipped');
	});
});

describe('sweep coordinate descent', () => {
	// symbol finds the answer, fts finds noise; with fts 2 vs symbol 1 the noise ranks first, so the descent should raise symbol.
	const concept = (id: string, split: 'train' | 'holdout'): SweepQuestion => question(id, 'concept', split, `${id}.ts`, {
		fts: [hit(`noise-${id}.ts`)],
		symbol: [hit(`${id}.ts`)],
	});
	const questions = [concept('c1', 'train'), concept('c2', 'train'), concept('c3', 'train'), concept('h1', 'holdout')];

	it('moves weights when the train objective improves, reports holdout beside it, and stays inside the grid', () => {
		const result = coordinateDescent({
			class: 'concept',
			start: w({ fts: 2, symbol: 1 }),
			train: questions.filter(item => item.split === 'train'),
			holdout: questions.filter(item => item.split === 'holdout'),
			fuse: fuseLaneHits,
			lanes: SWEEP_LANES.filter(lane => lane !== 'neural'),
		});
		assert.ok(result.after.train.mrr > result.before.train.mrr);
		assert.equal(result.after.train.recall1, 1);
		assert.equal(result.after.holdout.recall1, 1, 'the holdout question moves with it');
		assert.ok(result.steps.length >= 1);
		assert.ok(result.steps.every(step => step.holdout.count === 1));
		assert.ok(result.proposed.symbol >= result.proposed.fts);
		assert.ok(result.passes <= 4);
		assert.ok(result.candidates.some(candidate => candidate.accepted));
		for (const lane of SWEEP_LANES) {
			assert.ok([0, 0.3, 0.5, 0.7, 1, 1.5, 2, 3].includes(result.proposed[lane]) || result.proposed[lane] === result.start[lane]);
		}
	});

	it('keeps the start weights when nothing improves, and breaks ties toward the start', () => {
		const good = [question('g', 'path', 'train', 'g.ts', { symbol: [hit('g.ts')], fts: [hit('g.ts')] })];
		const result = coordinateDescent({ class: 'path', start: w({ symbol: 1, fts: 1 }), train: good, holdout: [], fuse: fuseLaneHits, lanes: SWEEP_LANES });
		assert.equal(distance(result.proposed, result.start), 0);
		assert.equal(result.steps.length, 0);
		assert.equal(result.passes, 1);
		assert.equal(result.after.holdout.count, 0);
	});

	it('picks the candidate nearest the start weights among equal-objective ones', () => {
		// At equal weights a.ts and b.ts tie (a.ts sorts first). Symbol 0.7, 0.5, 0.3 and 0 all put b.ts first; the smallest move wins.
		const items = [question('t', 'usage', 'train', 'b.ts', { fts: [hit('b.ts')], symbol: [hit('a.ts')] })];
		const result = coordinateDescent({ class: 'usage', start: w({ symbol: 1, fts: 1 }), train: items, holdout: [], fuse: fuseLaneHits, lanes: ['symbol', 'fts'] });
		assert.equal(result.steps.length, 1);
		assert.equal(result.steps[0].lane, 'symbol');
		assert.equal(result.proposed.symbol, 0.7, 'symbol 0.7 is the smallest move that ranks b.ts first');
	});

	it('never proposes an all-zero table', () => {
		// The only lane that finds the answer scores a rank-2 hit; removing it would "improve" nothing, but the guard must hold anyway.
		const items = [question('z', 'error', 'train', 'z.ts', { fts: [hit('z.ts')] })];
		const result = coordinateDescent({ class: 'error', start: w({ fts: 1 }), train: items, holdout: [], fuse: fuseLaneHits, lanes: ['fts', 'symbol'], values: [0, 1] });
		assert.ok(result.candidates.some(candidate => candidate.rejected === 'all-zero table'));
		assert.ok(SWEEP_LANES.some(lane => result.proposed[lane] > 0));
		// A table where only zeros can win: with no questions every candidate ties; nothing moves, so nothing becomes all-zero.
		const empty = coordinateDescent({ class: 'error', start: w({ fts: 1 }), train: [], holdout: [], fuse: fuseLaneHits, values: [0] });
		assert.deepEqual(empty.proposed, w({ fts: 1 }));
	});
});

describe('sweep identifier canary', () => {
	// Lowering symbol lifts the answer of i1..i3 (found by fts, outranked by a symbol-only noise hit) but pushes i4 (found only
	// by symbol, behind six fts hits) out of the top 5. That raises the train objective and breaks Recall@5, so the canary must reject it.
	const noise = (tag: string): CodeIndexHit[] => Array.from({ length: 6 }, (_, index) => hit(`${tag}-${index}.ts`));
	const lure = (id: string): SweepQuestion => question(id, 'identifier', 'train', `${id}.ts`, { symbol: [hit(`n-${id}.ts`)], fts: [hit(`${id}.ts`)] });
	const train = [lure('i1'), lure('i2'), lure('i3'), question('i4', 'identifier', 'train', 'four.ts', { symbol: [hit('four.ts')], fts: noise('x') })];
	const holdout = [question('i5', 'identifier', 'holdout', 'five.ts', { symbol: [hit('five.ts')], fts: noise('y') })];
	const start = w({ symbol: 3, fts: 1 });

	it('detects a Recall@5 drop on either split', () => {
		const base = { train: scoreWeights(train, start, fuseLaneHits), holdout: scoreWeights(holdout, start, fuseLaneHits) };
		assert.equal(base.train.recall5, 1);
		assert.equal(base.holdout.recall5, 1);
		assert.equal(canaryBroken(base, base), undefined);
		const dropped = { train: base.train, holdout: scoreWeights(holdout, w({ fts: 1 }), fuseLaneHits) };
		assert.match(canaryBroken(base, dropped) ?? '', /holdout/);
	});

	it('rejects candidates that break it, even when they raise the train objective', () => {
		const run = (canary?: boolean) => coordinateDescent({ class: 'identifier', start, train, holdout, fuse: fuseLaneHits, lanes: ['symbol'], values: [0, 0.3, 3], canary });
		const guarded = run();
		assert.equal(guarded.after.train.recall5, 1);
		assert.equal(guarded.after.holdout.recall5, 1);
		assert.deepEqual(guarded.proposed, start);
		assert.ok(guarded.candidates.some(candidate => candidate.rejected?.startsWith('canary') && candidate.objective > objective(guarded.before.train)), 'an improving candidate was rejected by the canary');
		const unguarded = run(false);
		assert.ok(unguarded.after.train.recall5 < 1 || unguarded.after.holdout.recall5 < 1, 'without the canary the same descent would break Recall@5');
	});

	it('applies the canary to the identifier class by default and reports it', () => {
		const result = runSweep([...train, ...holdout], { identifier: start }, fuseLaneHits, { neural: false });
		assert.equal(result.classes[0].canary, true);
		assert.equal(result.overall.after.train.recall5, 1);
		assert.equal(result.overall.after.holdout.recall5, 1);
		const report = formatSweepReport(result, { neural: false });
		assert.match(report, /Identifier canary: Recall@5 train 100\.0%, holdout 100\.0%/);
		const payload = sweepPayload(result, { neural: false });
		assert.ok(Array.isArray(payload.classes));
	});
});

describe('sweep report and run', () => {
	it('classes are tuned independently, and the report has both splits', () => {
		const questions = [
			question('a', 'concept', 'train', 'a.ts', { fts: [hit('x.ts')], symbol: [hit('a.ts')] }),
			question('b', 'error', 'train', 'b.ts', { fts: [hit('b.ts')], symbol: [hit('x.ts')] }),
			question('c', 'error', 'holdout', 'c.ts', { fts: [hit('c.ts')], symbol: [hit('x.ts')] }),
		];
		const start: WeightTables = { concept: w({ fts: 2, symbol: 1 }), error: w({ fts: 1, symbol: 1 }), path: w({ path: 1 }) };
		const result = runSweep(questions, start, fuseLaneHits, { neural: false, classes: ['concept', 'error', 'path'] });
		assert.deepEqual(result.classes.map(item => item.class), ['concept', 'error', 'path']);
		assert.deepEqual(result.proposed.path, start.path);
		assert.ok(result.proposed.concept.symbol >= result.proposed.concept.fts);
		assert.equal(result.overall.before.holdout.count, 1);
		const report = formatSweepReport(result, { neural: false });
		assert.match(report, /\| concept \| train \| 1 \|/);
		assert.match(report, /\| error \| holdout \| 1 \|/);
		assert.match(report, /ALL/);
	});

	it('real LANE_WEIGHTS tables have every lane the sweep tunes', () => {
		for (const table of Object.values(LANE_WEIGHTS)) {
			assert.deepEqual(Object.keys(table).sort(), [...SWEEP_LANES].sort());
		}
		assert.deepEqual(resolveLaneWeights('concept'), LANE_WEIGHTS.concept);
	});
});

describe('sweep against the store (where-is fixture, no neural)', () => {
	function fixtureFiles(): Array<{ path: string; content: string }> {
		const files: Array<{ path: string; content: string }> = [];
		const walk = (directory: string): void => {
			for (const entry of readdirSync(directory, { withFileTypes: true })) {
				const full = path.join(directory, entry.name);
				if (entry.isDirectory()) {
					walk(full);
				} else if (entry.name.endsWith('.ts')) {
					files.push({ path: path.relative(fixtureRoot, full).replace(/\\/g, '/'), content: readFileSync(full, 'utf8') });
				}
			}
		};
		walk(path.join(fixtureRoot, 'src'));
		return files;
	}

	it('fusing the cached lanes equals the store\'s own lexical fusion, and the cache round-trips', async () => {
		const mods = await loadSweepModules();
		const files = fixtureFiles();
		const queries = (JSON.parse(readFileSync(path.join(fixtureRoot, 'questions.json'), 'utf8')) as Array<{ query: string }>).map(item => item.query);
		const built = await buildRepoStore(mods.base, 'sweep-smoke', files, { neural: false });
		try {
			for (const query of queries) {
				const run = await collectLanes(mods, built.store, query, { neural: false });
				const weights = mods.resolveLaneWeights(run.queryClass);
				const mine = mods.fuseLaneHits(run.lanes, weights, 10);
				const theirs = (built.store.lexicalSearch as unknown as (text: string, limit: number) => { fused: CodeIndexHit[] }).call(built.store, query.trim(), 20).fused;
				assert.deepEqual(mine.map(row => `${row.path}:${row.startLine}:${row.symbol}`), theirs.map(row => `${row.path}:${row.startLine}:${row.symbol}`), query);
			}
		} finally {
			built.cleanup();
		}
		assert.notEqual(corpusFingerprint(files, 'a'), corpusFingerprint(files, 'b'));
		assert.equal(corpusFingerprint(files, 'a'), corpusFingerprint(files, 'a'));
	});
});

describe('retrieval weight sweep on real repos (TEENVA_RETRIEVAL_EVAL_SWEEP=1)', { skip: HEAVY ? false : 'set TEENVA_RETRIEVAL_EVAL_SWEEP=1 to run' }, () => {
	it('collects every lane once, sweeps the weights per class and prints the proposal', { timeout: 6 * 60 * 60 * 1000 }, async () => {
		const set = loadRealQuestionSet();
		const mods = await loadSweepModules();
		const probe = await resolveNeural(mods);
		out(`retrieval-sweep: source ${mods.base.srcDir}`);
		out(`retrieval-sweep: ${probe.note}${probe.ok ? '' : ' (neural lane excluded)'}`);
		const repos = (process.env.TEENVA_RETRIEVAL_EVAL_REPOS || '').split(',').map(item => item.trim()).filter(Boolean);
		const classes = (process.env.TEENVA_RETRIEVAL_SWEEP_CLASSES || '').split(',').map(item => item.trim()).filter(Boolean);
		const collected = await collectSweepQuestions(mods, set, {
			neural: probe.ok,
			cacheFile: process.env.TEENVA_RETRIEVAL_SWEEP_CACHE,
			repos: repos.length > 0 ? repos : undefined,
			log: out,
		});
		assert.ok(collected.questions.length > 0, 'no question was available to score');
		const holdout = collected.questions.filter(item => item.split === 'holdout').length;
		const note = `${collected.questions.length} questions (${collected.questions.length - holdout} train, ${holdout} holdout); `
			+ `${collected.cacheHits} served from the cache, ${collected.laneRuns} ran their lanes; ${collected.neuralNotes.join('; ')}`
			+ (holdout === 0 ? '; no holdout questions in the set yet, holdout columns are empty' : '');
		const startTables: WeightTables = Object.fromEntries((['identifier', 'path', 'error', 'usage', 'concept'] as const).map(cls => [cls, mods.resolveLaneWeights(cls)]));
		const result = runSweep(collected.questions, startTables, mods.fuseLaneHits, { neural: probe.ok, classes: classes.length > 0 ? classes : undefined });
		out('');
		out(formatSweepReport(result, { neural: probe.ok, note }));
		let verify: Awaited<ReturnType<typeof verifyWeights>> | undefined;
		if (process.env.TEENVA_RETRIEVAL_SWEEP_VERIFY === '1') {
			out('');
			verify = await verifyWeights(mods, set, result.proposed, { neural: probe.ok, repos: repos.length > 0 ? repos : undefined, classes: classes.length > 0 ? classes : undefined, log: out });
			out(formatVerify(verify));
		}
		const target = process.env.TEENVA_RETRIEVAL_SWEEP_OUT;
		if (target) {
			writeFileSync(target, JSON.stringify(sweepPayload(result, { source: mods.base.srcDir, neural: probe.ok, note, questions: collected.questions.length, train: collected.questions.length - holdout, holdout }, verify), null, 1));
			out(`retrieval-sweep: wrote ${target}`);
		}
	});
});
