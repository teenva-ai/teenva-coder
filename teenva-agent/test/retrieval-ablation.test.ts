/**
 * Retrieval ablation on real repos (3.15.F3).
 *
 *   Fast (always, part of `node --test test/*.test.ts`): the question set is well formed and grounded, and the
 *   harness runs end to end on the 8-query where-is fixture.
 *
 *   Heavy (on demand): indexes the real repos and prints Recall@K / MRR tables.
 *
 *     TEENVA_RETRIEVAL_EVAL=1 node --experimental-strip-types test/retrieval-ablation.test.ts
 *     npm run retrieval:eval
 *
 *   Knobs (all optional):
 *     TEENVA_RETRIEVAL_EVAL_NEURAL=0          skip the neural configs even when Ollama answers
 *     TEENVA_RETRIEVAL_EVAL_NEURAL_BUDGET_S   stop embedding after this many seconds per repo (default 3600)
 *     TEENVA_RETRIEVAL_EVAL_STORE=<dir>       keep the indexes (and neural vectors) between runs
 *     TEENVA_RETRIEVAL_EVAL_REPOS=editor,backend   which repos to score (default: the repos with train questions; add web,py2 for the holdout)
 *     TEENVA_RETRIEVAL_EVAL_CONFIGS=full,lane:neural   which configs to run (ids as in the first table column order)
 *     TEENVA_RETRIEVAL_EVAL_OUT=<file.json>   also write the numbers as JSON
 *     TEENVA_RETRIEVAL_SRC=<dir>              score another copy of src/ (for example a baseline snapshot)
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hitMatchesFile, rankedMetrics, summarizeRetrievalLog } from '../src/code-index/metrics.ts';
import { metricsFor, buildConfigs, buildRepoStore, classAgreement, formatTables, loadModules, missReport, probeEmbedder, runConfig, type RepoRun } from './retrieval-ablation-lib.ts';
import { QUERY_CLASSES, QUESTION_SPLITS, collectCorpus, defaultRepoNames, groundingProblems, loadRealQuestionSet, repoAvailable, splitOf, type CorpusFile, type RealQuestion } from './retrieval-corpus.ts';

const HEAVY = process.env.TEENVA_RETRIEVAL_EVAL === '1';
const fixtureRoot = path.join(import.meta.dirname, 'fixtures/where-is');

function out(text: string): void {
	process.stdout.write(`${text}\n`);
}

function fixtureCorpus(): { files: CorpusFile[]; questions: RealQuestion[] } {
	const files: CorpusFile[] = [];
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
	const raw = JSON.parse(readFileSync(path.join(fixtureRoot, 'questions.json'), 'utf8')) as Array<{ query: string; path: string; symbol: string }>;
	const questions = raw.map((item, index): RealQuestion => ({
		id: `smoke${index + 1}`,
		repo: 'fixture',
		class: 'concept',
		query: item.query,
		path: item.path,
		symbol: item.symbol,
		evidence: item.symbol,
	}));
	return { files, questions };
}

describe('real question set', () => {
	it('is large, covers every class, and is grounded in the repos', () => {
		const set = loadRealQuestionSet();
		assert.ok(set.questions.length >= 60, `expected at least 60 questions, got ${set.questions.length}`);
		for (const cls of QUERY_CLASSES) {
			const count = set.questions.filter(question => question.class === cls).length;
			assert.ok(count >= 5, `class ${cls} has only ${count} questions`);
		}
		assert.ok(Object.keys(set.repos).length >= 2);
		const available = Object.values(set.repos).filter(repoAvailable);
		if (available.length === 0) {
			out('# retrieval-ablation: repos not on this machine, grounding check skipped');
			return;
		}
		assert.deepEqual(groundingProblems(set), []);
	});

	it('splits the set into train and held-out rows, with a held-out set per class, per language and for the new repos', () => {
		const set = loadRealQuestionSet();
		for (const question of set.questions) {
			assert.ok(QUESTION_SPLITS.includes(splitOf(question)), `${question.id}: split must be train or holdout, got ${question.split}`);
		}
		const train = set.questions.filter(question => splitOf(question) === 'train');
		const holdout = set.questions.filter(question => splitOf(question) === 'holdout');
		assert.ok(train.length >= 60, `expected at least 60 train questions, got ${train.length}`);
		assert.ok(holdout.length >= 40, `expected at least 40 holdout questions, got ${holdout.length}`);
		for (const cls of QUERY_CLASSES) {
			const count = holdout.filter(question => question.class === cls).length;
			assert.ok(count >= 6, `class ${cls} has only ${count} holdout questions`);
		}
		assert.ok(holdout.filter(question => question.class === 'concept').length >= 10, 'concept is the hard class: need at least 10 holdout questions');
		// Held-out rows come from repos the weights were not tuned on; train rows never use them.
		for (const name of ['web', 'py2']) {
			assert.ok(set.repos[name], `repo ${name} is missing`);
			assert.ok(train.every(question => question.repo !== name), `repo ${name} must be held out only`);
		}
		assert.ok(holdout.filter(question => question.repo === 'py2').length >= 10, 'the Python holdout repo py2 needs at least 10 questions');
		assert.ok(holdout.filter(question => question.repo === 'web').length >= 30, 'the web holdout repo needs at least 30 questions');
		assert.ok(holdout.every(question => !defaultRepoNames(set).includes(question.repo)), 'holdout repos must not be scored by default');
		assert.deepEqual(defaultRepoNames(set), ['editor', 'backend']);
		assert.equal(new Set(set.questions.map(question => question.id)).size, set.questions.length);
	});

	it('keeps the 8-query fixture as a smoke set that is not the main set', () => {
		const set = loadRealQuestionSet();
		const smoke = JSON.parse(readFileSync(path.join(fixtureRoot, 'questions.json'), 'utf8')) as unknown[];
		assert.equal(smoke.length, 8);
		assert.ok(set.questions.length > smoke.length * 5);
	});
});

describe('retrieval metrics helpers', () => {
	it('scores Recall@K and MRR on files, honouring alsoPaths', () => {
		const rows = [
			{ expected: { query: 'a', path: 'a.ts' }, hits: [{ path: 'a.ts' }, { path: 'x.ts' }] },
			{ expected: { query: 'b', path: 'b.ts', alsoPaths: ['c.ts'] }, hits: [{ path: 'x.ts' }, { path: 'y.ts' }, { path: 'c.ts' }] },
			{ expected: { query: 'z', path: 'z.ts' }, hits: [{ path: 'x.ts' }] },
		];
		const got = rankedMetrics(rows);
		assert.equal(got.count, 3);
		assert.equal(got.recall1, 1 / 3);
		assert.equal(got.recall3, 2 / 3);
		assert.equal(got.recall10, 2 / 3);
		assert.ok(Math.abs(got.mrr - (1 + 1 / 3) / 3) < 1e-9);
		assert.equal(rankedMetrics([]).mrr, 0);
		assert.equal(hitMatchesFile({ path: 'c.ts' }, rows[1].expected), true);
		assert.equal(hitMatchesFile({ path: 'q.ts' }, rows[1].expected), false);
	});

	it('summarises the retrieval log per source and skips torn lines', () => {
		const text = [
			'{"latencyMs":10,"hitCount":4,"fileCount":9,"source":"local"}',
			'{"latencyMs":30,"hitCount":0,"fileCount":9,"source":"local"}',
			'not json',
			'{"latencyMs":200,"hitCount":6,"fileCount":9,"source":"remote","remote":{"rerank":{"used":true}}}',
			'',
		].join('\n');
		const summary = summarizeRetrievalLog(text);
		assert.equal(summary.count, 3);
		assert.equal(summary.emptyRate, 1 / 3);
		assert.equal(summary.meanHits, 10 / 3);
		assert.deepEqual(Object.keys(summary.bySource), ['local', 'remote']);
		assert.equal(summary.bySource.local.count, 2);
		assert.equal(summary.bySource.local.emptyRate, 0.5);
		assert.equal(summary.bySource.remote.p95Ms, 200);
		assert.equal(summarizeRetrievalLog('').count, 0);
	});
});

describe('retrieval ablation harness (smoke)', () => {
	it('runs every offline config on the where-is fixture and scores it', async () => {
		const mods = await loadModules();
		const { files, questions } = fixtureCorpus();
		const built = await buildRepoStore(mods, 'smoke', files, { neural: false });
		try {
			const configs = buildConfigs(mods, { neuralAvailable: false });
			assert.ok(configs.some(config => config.id === 'full'));
			assert.ok(configs.some(config => config.id === 'lexical'));
			assert.ok(configs.some(config => config.id === 'lexical+rerank'));
			assert.ok(configs.some(config => config.id.startsWith('lane:')));
			assert.ok(!configs.some(config => config.neural), 'neural configs must be skipped when no embedder is reachable');
			const runs = [];
			for (const config of configs) {
				runs.push(await runConfig(mods, config, built.store, questions));
			}
			const repoRun: RepoRun = { repo: 'fixture', fileCount: built.fileCount, neuralNote: built.neuralNote, runs };
			const full = metricsFor(runs.find(run => run.config.id === 'full')?.results ?? []);
			const lexical = metricsFor(runs.find(run => run.config.id === 'lexical')?.results ?? []);
			assert.equal(full.count, 8);
			assert.ok(full.recall5 >= 0.75, `full pipeline Recall@5 on the fixture fell to ${full.recall5}`);
			assert.ok(lexical.recall5 >= 0.75, `lexical Recall@5 on the fixture fell to ${lexical.recall5}`);
			const tables = formatTables([repoRun]);
			assert.match(tables, /### Overall/);
			assert.match(tables, /Recall@5 by class/);
			assert.ok(typeof missReport([repoRun], 'full') === 'string');
		} finally {
			built.cleanup();
		}
	});
});

describe('retrieval ablation on real repos (TEENVA_RETRIEVAL_EVAL=1)', { skip: HEAVY ? false : 'set TEENVA_RETRIEVAL_EVAL=1 to run' }, () => {
	it('indexes the real repos and prints Recall@K and MRR tables', { timeout: 6 * 60 * 60 * 1000 }, async () => {
		const set = loadRealQuestionSet();
		const mods = await loadModules();
		const probe = await probeEmbedder(mods);
		out(`retrieval-ablation: source ${mods.srcDir}`);
		out(`retrieval-ablation: ${probe.note}${probe.ok ? '' : ' (neural configs skipped)'}`);
		const wanted = (process.env.TEENVA_RETRIEVAL_EVAL_REPOS || defaultRepoNames(set).join(',')).split(',').map(item => item.trim()).filter(Boolean);
		const only = (process.env.TEENVA_RETRIEVAL_EVAL_CONFIGS || '').split(',').map(item => item.trim()).filter(Boolean);
		const configs = buildConfigs(mods, { neuralAvailable: probe.ok }).filter(config => only.length === 0 || only.includes(config.id));
		const repoRuns: RepoRun[] = [];
		for (const repoName of wanted) {
			const spec = set.repos[repoName];
			if (!spec || !repoAvailable(spec)) {
				out(`retrieval-ablation: repo ${repoName} not available, skipped`);
				continue;
			}
			const files = collectCorpus(spec);
			const questions = set.questions.filter(question => question.repo === repoName);
			out(`retrieval-ablation: indexing ${repoName}: ${files.length} files, ${questions.length} questions`);
			const started = Date.now();
			const built = await buildRepoStore(mods, repoName, files, { neural: probe.ok, log: out });
			out(`retrieval-ablation: ${repoName} indexed in ${Math.round((Date.now() - started) / 1000)}s (${built.fileCount} files in the index; ${built.neuralNote})`);
			try {
				const runs = [];
				for (const config of configs) {
					runs.push(await runConfig(mods, config, built.store, questions));
				}
				repoRuns.push({ repo: repoName, fileCount: built.fileCount, neuralNote: built.neuralNote, runs });
			} finally {
				built.cleanup();
			}
		}
		assert.ok(repoRuns.length > 0, 'no repo was available to score');
		out('');
		out(formatTables(repoRuns));
		const agreement = classAgreement(repoRuns);
		if (agreement) {
			out('');
			out(`### Classifier agreement: ${agreement.agree}/${agreement.known}`);
			for (const line of agreement.mismatches) {
				out(`- ${line}`);
			}
		}
		out('');
		out('### Misses of the full pipeline (rank > 1)');
		out(missReport(repoRuns, 'full'));
		const target = process.env.TEENVA_RETRIEVAL_EVAL_OUT;
		if (target) {
			const payload = {
				source: mods.srcDir,
				neural: probe.ok,
				repos: repoRuns.map(repo => ({
					repo: repo.repo,
					fileCount: repo.fileCount,
					configs: repo.runs.map(run => ({
						id: run.config.id,
						label: run.config.label,
						overall: metricsFor(run.results),
						byClass: Object.fromEntries(QUERY_CLASSES.map(cls => [cls, metricsFor(run.results, question => question.class === cls)])),
						queries: run.results.map(row => ({ id: row.question.id, top: row.hits.slice(0, 10).map(hit => hit.path), ms: Math.round(row.ms) })),
					})),
				})),
			};
			writeFileSync(target, JSON.stringify(payload, null, 1));
			out(`retrieval-ablation: wrote ${target}`);
		}
	});
});
