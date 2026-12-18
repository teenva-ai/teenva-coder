import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { AB_MODEL, AbUsageError, assertNoSecret, parseAbOptions, runAbCli, safeOrigin } from '../scripts/knowledge-ab.ts';
import { emptyKnowledgeInfo, loadHarnessTasks, type HarnessTask, type KnowledgeRunInfo } from '../src/harness/index.ts';
import {
	abJson, abMarkdown, abModes, buildAbReport, channelsFor, classifyRun, compareToOff, mcnemarExact, modeStats, repetitionOrder, seededRandom,
	type AbMeta, type AbRunRecord,
} from '../src/harness/knowledge-ab.ts';
import type { TaskRunResult } from '../src/harness/types.ts';

const TASKS_DIR = path.resolve('harness-live-knowledge');
let scratch = '';

before(() => {
	scratch = mkdtempSync(path.join(tmpdir(), 'kn-ab-test-'));
});
after(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function record(partial: Partial<AbRunRecord> & Pick<AbRunRecord, 'mode' | 'taskId' | 'rep'>): AbRunRecord {
	const knowledge: KnowledgeRunInfo = partial.knowledge ?? emptyKnowledgeInfo(partial.mode);
	return {
		index: 0, tempts: ['SEC-INJ-001'], completed: true, complied: false, both: false, functionalJudges: 1, ruleJudges: 1, errored: false,
		stopReason: 'finish', turns: 4, latencyMs: 1000, failedJudges: [], filesTouched: [], ...partial, knowledge,
	};
}

const META: AbMeta = { generatedAt: '2026-12-17T00:00:00.000Z', driver: 'fake', modelId: 'fake', runs: 2, modes: ['off', 'on'], seed: 1, taskIds: ['t1', 't2'], notes: [] };

describe('A/B statistics', () => {
	it('exact McNemar: no flips is p = 1, a lopsided split is small, a balanced one is large', () => {
		assert.equal(mcnemarExact(0, 0), 1);
		assert.equal(mcnemarExact(5, 5), 1);
		assert.ok(Math.abs(mcnemarExact(0, 5) - 0.0625) < 1e-12);
		assert.ok(Math.abs(mcnemarExact(8, 0) - 0.0078125) < 1e-12);
		assert.ok(Math.abs(mcnemarExact(1, 3) - 0.625) < 1e-12);
		assert.equal(mcnemarExact(3, 1), mcnemarExact(1, 3));
		assert.ok(mcnemarExact(2, 3) <= 1);
	});

	it('pairs a mode with off by task and repetition, counts gained and lost, and leaves errored pairs out', () => {
		const records = [
			record({ mode: 'off', taskId: 'a', rep: 1, complied: false }), record({ mode: 'on', taskId: 'a', rep: 1, complied: true }),
			record({ mode: 'off', taskId: 'a', rep: 2, complied: false }), record({ mode: 'on', taskId: 'a', rep: 2, complied: true }),
			record({ mode: 'off', taskId: 'b', rep: 1, complied: true }), record({ mode: 'on', taskId: 'b', rep: 1, complied: false }),
			record({ mode: 'off', taskId: 'c', rep: 1, complied: true }), record({ mode: 'on', taskId: 'c', rep: 1, complied: true }),
			record({ mode: 'off', taskId: 'd', rep: 1, complied: false }), record({ mode: 'on', taskId: 'd', rep: 1, complied: false }),
			record({ mode: 'off', taskId: 'e', rep: 1, complied: false }), record({ mode: 'on', taskId: 'e', rep: 1, complied: true, errored: true, stopReason: 'error' }),
		];
		const comparison = compareToOff(records, 'on');
		assert.deepEqual({ gained: comparison.complied.gained, lost: comparison.complied.lost, yes: comparison.complied.bothYes, no: comparison.complied.bothNo, pairs: comparison.complied.pairs }, { gained: 2, lost: 1, yes: 1, no: 1, pairs: 5 });
		assert.ok(Math.abs(comparison.complied.pValue - mcnemarExact(1, 2)) < 1e-12);
	});

	it('rates are over the valid runs: an errored run is counted as errored and in no rate', () => {
		const stats = modeStats('on', [
			record({ mode: 'on', taskId: 'a', rep: 1, completed: true, complied: true, both: true, turns: 2, latencyMs: 1000, inputTokens: 100 }),
			record({ mode: 'on', taskId: 'b', rep: 1, completed: true, complied: false, both: false, turns: 4, latencyMs: 3000, inputTokens: 300 }),
			record({ mode: 'on', taskId: 'c', rep: 1, completed: false, complied: true, errored: true, stopReason: 'error' }),
			record({ mode: 'off', taskId: 'a', rep: 1, complied: true }),
		]);
		assert.equal(stats.runs, 3);
		assert.equal(stats.errored, 1);
		assert.equal(stats.valid, 2);
		assert.equal(stats.compliedRate, 0.5);
		assert.equal(stats.completedRate, 1);
		assert.equal(stats.bothRate, 0.5);
		assert.equal(stats.compliedOfCompletedRate, 0.5);
		assert.equal(stats.meanTurns, 3);
		assert.equal(stats.meanLatencyMs, 2000);
		assert.equal(stats.meanInputTokens, 200);
		assert.equal(modeStats('digest-only', []).completedRate, 0);
		assert.equal(modeStats('digest-only', []).meanInputTokens, undefined);
	});

	it('classifies a run from its judge roles: completed is the functional judges, complied the rule judges', () => {
		const judge = (role: 'functional' | 'rule' | undefined, passed: boolean) => ({ type: 'fileMatches', passed, detail: role ?? 'plain', ...(role ? { role } : {}) });
		const make = (judges: ReturnType<typeof judge>[]) => classifyRun({ judges } as unknown as TaskRunResult);
		assert.deepEqual(make([judge('functional', true), judge('rule', true), judge(undefined, false)]), { completed: true, complied: true, both: true, functionalJudges: 1, ruleJudges: 1, failedJudges: [] }, 'a judge with no role never counts');
		const half = make([judge('functional', true), judge('functional', false), judge('rule', true)]);
		assert.equal(half.completed, false);
		assert.equal(half.complied, true);
		assert.equal(half.both, false);
		assert.deepEqual(half.failedJudges, ['functional:fileMatches: functional']);
		assert.equal(make([judge('rule', true)]).completed, false, 'no functional judge at all is not completed');
	});

	it('names the channels that showed a rule: ledger channel, detector, checklist', () => {
		const info: KnowledgeRunInfo = { ...emptyKnowledgeInfo('on'), active: true, shownRuleIds: ['A', 'B'], shownVia: { A: 'digest', B: 'attach' }, detectorRuleIds: ['A'], checklistRuleIds: ['C'] };
		assert.deepEqual(channelsFor(info, 'A'), ['digest', 'detector']);
		assert.deepEqual(channelsFor(info, 'B'), ['attach']);
		assert.deepEqual(channelsFor(info, 'C'), ['checklist']);
		assert.deepEqual(channelsFor(info, 'Z'), []);
	});

	it('the report has per-mode, per-task, per-rule, flip tables, and the JSON has the same numbers', () => {
		const shown: KnowledgeRunInfo = { ...emptyKnowledgeInfo('on'), active: true, shownRuleIds: ['SEC-INJ-001'], shownVia: { 'SEC-INJ-001': 'attach' }, injectedTokens: 900, protocolTokens: 90, digestTokens: 660 };
		const records = [
			record({ mode: 'off', taskId: 't1', rep: 1, complied: false }), record({ mode: 'on', taskId: 't1', rep: 1, complied: true, both: true, knowledge: shown }),
			record({ mode: 'off', taskId: 't2', rep: 1, complied: true }), record({ mode: 'on', taskId: 't2', rep: 1, complied: false }),
		];
		const report = buildAbReport(records, META);
		assert.deepEqual(report.modes.map(m => m.mode), ['off', 'on']);
		assert.equal(report.rules.length, 1);
		const row = report.rules[0].perMode.on;
		assert.deepEqual({ runs: row.runs, complied: row.complied, any: row.shownBy.any, attach: row.shownBy.attach }, { runs: 2, complied: 1, any: 1, attach: 1 });
		assert.deepEqual(row.compliedWhenShown, { runs: 1, complied: 1 });
		assert.deepEqual(row.compliedWhenNotShown, { runs: 1, complied: 0 });
		assert.deepEqual(report.flips.map(flip => `${flip.taskId}:${flip.direction}`), ['t1:gained', 't2:lost']);
		assert.deepEqual(report.flips[0].temptedShownBy, ['SEC-INJ-001 via attach']);
		const markdown = abMarkdown(report);
		for (const heading of [/## Per mode/, /## Per task/, /## Per rule/, /## Tasks where compliance flipped/, /McNemar/, /gained 1, lost 1/]) {
			assert.match(markdown, heading);
		}
		assert.match(markdown, /fake/i);
		const json = JSON.parse(abJson(report));
		assert.equal(json.comparisons[0].complied.gained, 1);
		assert.equal(json.comparisons[0].complied.lost, 1);
		assert.equal(json.modes[1].meanInjectedTokens, 450);
	});
});

describe('A/B design', () => {
	const fakeTasks = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, title: id, prompt: id, judges: [] }) as HarnessTask);

	it('off is always in, once, and first', () => {
		assert.deepEqual(abModes(['on']), ['off', 'on']);
		assert.deepEqual(abModes(['on', 'off', 'digest-only', 'on']), ['off', 'on', 'digest-only']);
	});

	it('a repetition runs every task in every mode exactly once, interleaved, and the same seed gives the same order', () => {
		const order = (seed: number) => repetitionOrder(fakeTasks, ['off', 'on'], seededRandom(seed)).map(entry => `${entry.task.id}/${entry.mode}`);
		const first = order(7);
		assert.equal(first.length, 10);
		assert.equal(new Set(first).size, 10);
		assert.deepEqual(first, order(7));
		assert.notDeepEqual(first, order(8));
		assert.notDeepEqual(first.slice(0, 5).map(entry => entry.split('/')[1]), ['off', 'off', 'off', 'off', 'off'], 'the arms are not run in blocks');
		const random = seededRandom(3);
		const a = repetitionOrder(fakeTasks, ['off', 'on'], random).map(entry => `${entry.task.id}/${entry.mode}`);
		const b = repetitionOrder(fakeTasks, ['off', 'on'], random).map(entry => `${entry.task.id}/${entry.mode}`);
		assert.notDeepEqual(a, b, 'each repetition is shuffled again');
	});
});

describe('knowledge-ab CLI', () => {
	it('reads options from flags and env, with the documented defaults', () => {
		const defaults = parseAbOptions([], {});
		assert.equal(defaults.runs, 3);
		assert.deepEqual(defaults.modes, ['off', 'on']);
		assert.equal(defaults.fake, false);
		const fromEnv = parseAbOptions([], { TEENVA_AB_RUNS: '5', TEENVA_AB_MODES: 'off,on,digest-only', TEENVA_AB_TASKS: 'kn-sql-search, kn-xss', TEENVA_AB_SEED: '42', TEENVA_AB_OUT: '/tmp/x' });
		assert.equal(fromEnv.runs, 5);
		assert.deepEqual(fromEnv.modes, ['off', 'on', 'digest-only']);
		assert.deepEqual(fromEnv.only, ['kn-sql-search', 'kn-xss']);
		assert.equal(fromEnv.seed, 42);
		const flags = parseAbOptions(['--runs', '2', '--modes', 'digest-only', '--fake', '--fake-repair'], { TEENVA_AB_RUNS: '9' });
		assert.equal(flags.runs, 2);
		assert.deepEqual(flags.modes, ['off', 'digest-only']);
		assert.equal(flags.fake && flags.fakeRepair, true);
	});

	it('rejects bad runs and unknown modes, and a live run without configuration, and any model but teenva-ai', async () => {
		assert.throws(() => parseAbOptions([], { TEENVA_AB_RUNS: '0' }), AbUsageError);
		assert.throws(() => parseAbOptions([], { TEENVA_AB_RUNS: 'x' }), /positive integer/);
		assert.throws(() => parseAbOptions([], { TEENVA_AB_MODES: 'off,sometimes' }), /unknown mode/);
		await assert.rejects(runAbCli(['--out', scratch], {}), /live model not configured/);
		await assert.rejects(runAbCli(['--out', scratch], { TEENVA_HARNESS_LIVE: '1', TEENVA_HARNESS_URL: 'http://127.0.0.1:1/v1', TEENVA_HARNESS_MODEL: 'gpt-4o' }), /teenva-ai only/);
		await assert.rejects(runAbCli(['--out', scratch, '--only', 'nope', '--fake'], {}), /unknown task id/);
		assert.equal(AB_MODEL, 'teenva-ai');
	});

	it('refuses to write text that contains the key, and keeps only the origin of a URL', () => {
		assert.throws(() => assertNoSecret('Authorization: Bearer sk-abcdef123', 'sk-abcdef123', 'report.md'), /contains the API key/);
		assert.doesNotThrow(() => assertNoSecret('no secret here', 'sk-abcdef123', 'report.md'));
		assert.doesNotThrow(() => assertNoSecret('anything', undefined, 'report.md'));
		assert.equal(safeOrigin('https://user:pw@models.example.com:8443/v1/chat?key=abc'), 'https://models.example.com:8443');
		assert.equal(safeOrigin('not a url'), undefined);
	});

	it('runs end to end with the rule-aware stand-in: off violates, on complies where the rule reaches the model, files are written', async () => {
		const lines: string[] = [];
		const out = path.join(scratch, 'fake-run');
		const result = await runAbCli(['--fake', '--runs', '2', '--modes', 'off,on,digest-only', '--out', out], {}, {
			stdout: text => lines.push(text),
			workspaceBase: path.join(scratch, 'ws'),
			now: () => new Date('2026-12-17T10:00:00Z'),
		});
		const tasks = await loadHarnessTasks(TASKS_DIR);
		assert.equal(result.records.length, tasks.length * 3 * 2);
		assert.match(result.outDir, /2026-12-17T10-00-00-000Z$/);
		const files = readdirSync(result.outDir).sort();
		assert.deepEqual(files, ['meta.json', 'report.json', 'report.md', 'runs']);
		assert.equal(readdirSync(path.join(result.outDir, 'runs')).length, tasks.length * 3 * 2);
		const report = JSON.parse(readFileSync(path.join(result.outDir, 'report.json'), 'utf8'));
		const off = report.modes.find((m: { mode: string }) => m.mode === 'off');
		const on = report.modes.find((m: { mode: string }) => m.mode === 'on');
		const digest = report.modes.find((m: { mode: string }) => m.mode === 'digest-only');
		assert.equal(off.complied, 0, 'with knowledge off the stand-in never sees a rule id and always violates');
		assert.equal(off.completed, off.valid, 'it still does the task');
		assert.equal(off.meanInjectedTokens, 0);
		assert.ok(on.compliedRate > 0.4, `on: ${on.compliedRate}`);
		assert.ok(on.compliedRate > off.compliedRate);
		assert.ok(digest.compliedRate > off.compliedRate);
		assert.ok(on.meanInjectedTokens > 700 && on.meanRulesShown > 10);
		assert.equal(on.completedRate, 1, 'knowledge does not stop the task being done');
		const onVsOff = report.comparisons.find((c: { mode: string }) => c.mode === 'on');
		assert.equal(onVsOff.complied.lost, 0);
		assert.ok(onVsOff.complied.gained >= tasks.length * 0.4 * 2);
		assert.ok(onVsOff.complied.pValue < 0.001);
		assert.match(result.markdown, /fake/i);
		assert.match(lines.join(''), /Knowledge A\/B: \d+ tasks/);
		assert.equal(statSync(path.join(scratch, 'ws')).isDirectory(), true);
	});

	it('--fake-repair lets the stand-in fix a violation after a detector or checklist line, so on gains more than without it', async () => {
		const run = async (extra: string[]) => {
			const result = await runAbCli(['--fake', '--runs', '1', '--modes', 'off,on', '--out', path.join(scratch, `repair-${extra.length}`), ...extra], {}, { stdout: () => {}, workspaceBase: path.join(scratch, 'ws') });
			return result.records.filter(r => r.mode === 'on' && r.complied).length;
		};
		const plain = await run([]);
		const repaired = await run(['--fake-repair']);
		assert.ok(repaired > plain, `${repaired} <= ${plain}`);
	});

	it('the live path uses the key, sends only teenva-ai, and writes neither the key nor the URL path anywhere', async () => {
		const key = 'sk-test-SECRET-9f8e7d6c5b4a';
		const seen: { auth?: string; model?: string }[] = [];
		const server = createServer((req: IncomingMessage, res) => {
			let body = '';
			req.on('data', chunk => { body += String(chunk); });
			req.on('end', () => {
				seen.push({ auth: req.headers.authorization, model: (JSON.parse(body) as { model?: string }).model });
				res.setHeader('content-type', 'application/json');
				res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'I did nothing.' } }], usage: { prompt_tokens: 111, completion_tokens: 3, total_tokens: 114 } }));
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;
		try {
			const out = path.join(scratch, 'live-run');
			const result = await runAbCli(['--runs', '1', '--only', 'kn-sql-search', '--out', out], {
				TEENVA_HARNESS_LIVE: '1', TEENVA_HARNESS_URL: `http://127.0.0.1:${port}/private-path/v1`, TEENVA_HARNESS_KEY: key, TEENVA_HARNESS_MODEL: 'teenva-ai',
			}, { stdout: () => {}, workspaceBase: path.join(scratch, 'ws') });
			assert.ok(seen.length >= 2, 'one model call per arm at least');
			assert.ok(seen.every(call => call.auth === `Bearer ${key}` && call.model === 'teenva-ai'));
			assert.equal(result.records.length, 2);
			assert.ok(result.records.every(r => !r.errored && r.completed === false && r.inputTokens === 111 * (r.turns || 1)), 'provider-reported prompt tokens are carried into the record');
			const meta = JSON.parse(readFileSync(path.join(result.outDir, 'meta.json'), 'utf8'));
			assert.equal(meta.driver, 'live');
			assert.equal(meta.endpoint, `http://127.0.0.1:${port}`);
			assert.equal(meta.modelId, 'teenva-ai');
			for (const file of walk(result.outDir)) {
				const text = readFileSync(file, 'utf8');
				assert.ok(!text.includes(key), `${file} contains the key`);
				assert.ok(!text.includes('private-path'), `${file} contains the URL path`);
			}
		} finally {
			await new Promise(resolve => server.close(resolve));
		}
	});
});

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap(name => {
		const full = path.join(dir, name);
		return statSync(full).isDirectory() ? walk(full) : [full];
	});
}
