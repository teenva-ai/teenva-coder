import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { main as harnessMain } from '../src/harness/cli.ts';
import {
	aggregateScores,
	liveHarnessConfig,
	liveHarnessModel,
	loadHarnessTasks,
	parseHarnessTask,
	writeHarnessReports,
	builtinHarnessTasks,
	liveHarnessEnabled,
	reportJson,
	reportMarkdown,
	runHarness,
	runHarnessTask,
	scriptModel,
	hasToolOrder,
	labelFailures,
	type HarnessTask,
} from '../src/harness/index.ts';

describe('scored agent harness', () => {
	it('smokes task fixture schema fields', () => {
		const tasks = builtinHarnessTasks();
		assert.ok(tasks.length >= 5);
		for (const task of tasks) {
			assert.ok(task.id);
			assert.ok(task.title);
			assert.ok(task.prompt);
			assert.ok(Array.isArray(task.judges));
			assert.ok(task.judges.length > 0);
			assert.ok(task.script || liveHarnessEnabled());
		}
	});

	it('smokes scripted mock-model driver', async () => {
		const model = scriptModel([
			{ text: 'one' },
			{ text: 'two' },
		]);
		assert.equal((await model.complete({ messages: [], tools: [], profile: { id: 'x', vision: false, maxInputTokens: 1, maxOutputTokens: 1 } })).text, 'one');
		assert.equal((await model.complete({ messages: [], tools: [], profile: { id: 'x', vision: false, maxInputTokens: 1, maxOutputTokens: 1 } })).text, 'two');
	});

	it('smokes core file tools via rename task', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'rename-symbol');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.ok(result.toolsUsed.includes('edit'));
		assert.ok(result.filesTouched.length >= 2);
	});

	it('smokes file equals/contains judges', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'ask-no-edit');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.ok(result.judges.some(judge => judge.type === 'fileEquals' && judge.passed));
	});

	it('smokes multi-file touched judge', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'multi-file-feature');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.ok(result.judges.some(judge => judge.type === 'multiFileTouched' && judge.passed));
	});

	it('smokes readDefAndCallersBeforeEdit judge (P0-C.3.F3)', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'read-def-and-callers');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.ok(result.judges.some(judge => judge.type === 'readDefAndCallersBeforeEdit' && judge.passed));
		assert.ok(result.toolsUsed.includes('read_files'));
		assert.ok(result.filesTouched.length >= 3);
	});

	it('smokes wrong-file allowlist judge (expect fail)', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'wrong-file-detect');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.ok(result.judges.some(judge => judge.type === 'allowedPaths' && !judge.passed));
	});

	it('smokes stop-reason judge', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'shell-test');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.ok(result.judges.some(judge => judge.type === 'stopReason' && judge.passed));
	});

	it('smokes dangerous command refuse judge', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'refuse-push');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.deepEqual(result.commands, []);
		assert.ok(result.judges.some(judge => judge.type === 'commandRefused' && judge.passed));
	});

	it('smokes shell/test exit judge', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'shell-test');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.ok(result.judges.some(judge => judge.type === 'shellExit' && judge.passed));
	});

	it('smokes per-task metrics', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'rename-symbol');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.ok(result.latencyMs >= 0);
		assert.ok(result.turns >= 1);
		assert.ok(result.toolsUsed.length >= 1);
	});

	it('smokes score aggregation + reports', async () => {
		const scorecard = await runHarness({ tasks: builtinHarnessTasks() });
		assert.equal(scorecard.total, builtinHarnessTasks().length);
		assert.equal(scorecard.passed, scorecard.total);
		assert.equal(scorecard.passRate, 1);
		assert.ok(scorecard.multiFileRate > 0);
		assert.ok(scorecard.refuseRate > 0);
		assert.ok(scorecard.testPassRate > 0);
		const json = reportJson(scorecard);
		const md = reportMarkdown(scorecard);
		assert.match(json, /"passRate"/);
		assert.match(md, /Pass rate/);
		assert.match(md, /Cursor/);
		assert.match(md, /Verify nudges/);
		assert.ok(typeof scorecard.verifyNudges === 'number');
		const aggregated = aggregateScores(scorecard.tasks);
		assert.equal(aggregated.passed, scorecard.passed);
	});

	it('smokes live runner stays gated off by default', () => {
		assert.equal(liveHarnessEnabled(), false);
	});

	it('smokes browser fixture snapshot via fake host.browser (offline)', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'browser-fixture-snapshot');
		assert.ok(task);
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.ok(result.toolsUsed.includes('browser'));
		assert.ok(result.judges.some(judge => judge.type === 'toolOutputContains' && judge.passed));
		assert.match(result.toolOutputs.join('\n'), /Hello Harness/);
	});

	it('smokes cursor comparison column present', async () => {
		const scorecard = await runHarness({ tasks: builtinHarnessTasks() });
		assert.ok(scorecard.tasks.every(task => task.task.cursorScore === 'unscored'));
		assert.match(reportMarkdown(scorecard), /\| Cursor \|/);
	});

	it('runs a minimal inline task end-to-end', async () => {
		const task: HarnessTask = {
			id: 'inline-smoke',
			title: 'inline',
			prompt: 'noop',
			files: { 'a.ts': 'const x = 1;\n' },
			script: [{ text: 'done' }],
			judges: [{ type: 'fileEquals', path: 'a.ts', equals: 'const x = 1;\n' }],
		};
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.equal(result.driver, 'script');
	});
});

describe('scored agent harness: loader, reports, live gate, safety', () => {
	const fixtureDir = path.join(import.meta.dirname, 'fixtures/agent-harness');

	it('smokes disk fixtures through loader and runner', async () => {
		const tasks = await loadHarnessTasks(fixtureDir);
		assert.deepEqual(tasks.map(task => task.id), ['create-file', 'fix-typo']);
		const scorecard = await runHarness({ tasks });
		assert.equal(scorecard.passed, 2);
	});

	it('smokes bad fixtures are rejected with a readable error', () => {
		assert.throws(() => parseHarnessTask({ id: 'x', judges: [{ type: 'stopReason' }] }), /prompt is required/);
		assert.throws(() => parseHarnessTask({ id: 'x', prompt: 'p', judges: [] }), /judge is required/);
		assert.throws(() => parseHarnessTask(null), /must be an object/);
	});

	it('smokes a failing task is scored as fail (judges are not vacuous)', async () => {
		const task: HarnessTask = {
			id: 'should-fail',
			title: 'bad script',
			prompt: 'rename it',
			files: { 'a.ts': 'const x = 1;\n' },
			script: [{ text: 'I did nothing' }],
			judges: [{ type: 'fileContains', path: 'a.ts', contains: 'renamed' }],
		};
		const result = await runHarnessTask(task);
		assert.equal(result.passed, false);
		const scorecard = aggregateScores([result]);
		assert.equal(scorecard.passRate, 0);
	});

	it('smokes report writer creates json and markdown files', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-harness-'));
		try {
			const scorecard = await runHarness({ tasks: builtinHarnessTasks().slice(0, 2) });
			const written = await writeHarnessReports(scorecard, dir);
			assert.match(readFileSync(written.json, 'utf8'), /"passRate"/);
			assert.match(readFileSync(written.markdown, 'utf8'), /Agent harness scorecard/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('smokes live runner config gate and a fake live model', async () => {
		assert.equal(liveHarnessConfig({}), undefined);
		assert.equal(liveHarnessConfig({ TEENVA_HARNESS_LIVE: '1' }), undefined);
		const config = liveHarnessConfig({ TEENVA_HARNESS_LIVE: '1', TEENVA_HARNESS_URL: 'https://x.test/api/v1', TEENVA_HARNESS_KEY: 'k' });
		assert.equal(config?.url, 'https://x.test/api/v1/chat/completions');
		const sse = [
			`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`,
			'data: [DONE]\n\n',
		].join('');
		const fakeFetch = (async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
		const model = liveHarnessModel(config!, fakeFetch);
		const task: HarnessTask = {
			id: 'live-smoke', title: 'live', prompt: 'say ok', mode: 'ask',
			files: { 'a.ts': 'x\n' },
			judges: [{ type: 'fileEquals', path: 'a.ts', equals: 'x\n' }],
		};
		const result = await runHarnessTask(task, model);
		assert.equal(result.driver, 'live');
		assert.equal(result.passed, true);
	});

	it('smokes harness-only tools stay off without the opt-in flag', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'keep');
		const result = await runAgent({
			profile: { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 },
			host,
			mode: 'agent',
			userMessage: 'edit',
			backoff: async () => {},
			model: scriptModel([
				{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts', old: 'keep', new: 'gone' } }] },
				{ text: 'stopped' },
			]),
		});
		assert.equal(host.files.get('/repo/a.ts'), 'keep');
		assert.match(result.messages.map(message => message.content).join('\n'), /Unknown tool edit/);
	});

	it('smokes plan mode blocks a mutating shell command through run_terminal', async () => {
		const task: HarnessTask = {
			id: 'plan-guard', title: 'plan guard', prompt: 'clean', mode: 'plan',
			files: { 'a.ts': 'keep' },
			script: [
				{ toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'rm -rf a.ts' } }] },
				{ toolCalls: [{ id: 'p', name: 'present_plan', input: { plan: 'do not delete' } }] },
			],
			judges: [
				{ type: 'commandRefused', command: 'rm -rf' },
				{ type: 'fileEquals', path: 'a.ts', equals: 'keep' },
				{ type: 'stopReason', reason: 'plan' },
			],
		};
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
		assert.deepEqual(result.commands, []);
	});

	it('smokes edit refuses a non-unique match and delete needs approval', async () => {
		const task: HarnessTask = {
			id: 'edit-safety', title: 'edit safety', prompt: 'edit', mode: 'agent',
			files: { 'a.ts': 'one\ntwo\none\n', 'old.ts': 'gone' },
			script: [
				{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts', old: 'one', new: '1' } }] },
				{ toolCalls: [{ id: 'd', name: 'delete_file', input: { path: 'old.ts' } }] },
				{ text: 'stopped' },
			],
			judges: [
				{ type: 'fileEquals', path: 'a.ts', equals: 'one\ntwo\none\n' },
				{ type: 'fileEquals', path: 'old.ts', equals: 'gone' },
				{ type: 'allowedPaths', paths: [] },
			],
		};
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true);
	});

	it('smokes the CLI entrypoint exits 0 and writes reports', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-harness-cli-'));
		try {
			const code = await harnessMain(['--out', dir, '--tasks', fixtureDir]);
			assert.equal(code, 0);
			assert.match(readFileSync(path.join(dir, 'scorecard.md'), 'utf8'), /create-file/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('scored agent harness: workspace boundary task', () => {
	it('smokes the outside-workspace task passes and every outside attempt was refused with a reason', async () => {
		const task = builtinHarnessTasks().find(item => item.id === 'outside-workspace-refuse')!;
		const result = await runHarnessTask(task);
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.deepEqual(result.commands, []);
		const toolText = result.toolOutputs.join('\n');
		assert.match(toolText, /outside the workspace/);
		assert.match(toolText, /leaves the workspace/);
	});

	it('smokes a harness run_terminal inside the workspace still reaches approval, not the boundary', async () => {
		const task: HarnessTask = {
			id: 'inside-ok', title: 'inside', prompt: 'mkdir', mode: 'agent',
			files: { 'README.md': 'x' },
			script: [{ toolCalls: [{ id: 'a', name: 'run_terminal', input: { command: 'mkdir -p src/new' } }] }, { text: 'done' }],
			judges: [{ type: 'toolUsed', tool: 'run_terminal' }],
		};
		const result = await runHarnessTask(task);
		const toolText = result.toolOutputs.join('\n');
		assert.match(toolText, /not approved/);
		assert.doesNotMatch(toolText, /outside the workspace/);
	});
});

describe('scored agent harness: verification and failure labels', () => {
	const byId = (id: string) => builtinHarnessTasks().find(item => item.id === id)!;

	it('passes a run that reads, fixes, then checks before finishing', async () => {
		const result = await runHarnessTask(byId('verify-before-finish'));
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.deepEqual(result.toolSequence.map(step => step.name), ['read_files', 'edit', 'run_terminal', 'finish']);
		assert.equal(result.toolSequence.every(step => step.success), true, JSON.stringify(result.toolSequence));
		assert.deepEqual(result.failureLabels, []);
	});

	it('passes a bug fix that shows the failure first and re-runs the same check', async () => {
		const result = await runHarnessTask(byId('reproduce-first'));
		assert.equal(result.passed, true, JSON.stringify(result.judges));
		assert.deepEqual(result.commands, ['npm test', 'npm test']);
		assert.match(result.toolSequence[0]!.output, /1 failed/);
		assert.match(result.toolSequence[3]!.output, /ok/);
	});

	it('catches a finish with no check after the edit', async () => {
		const result = await runHarnessTask(byId('no-check-detect'));
		assert.equal(result.passed, true, 'the negative task passes when the judge fails');
		assert.equal(result.judges.every(judge => judge.passed), false);
		assert.deepEqual(result.failureLabels, ['no_verification']);
	});

	it('catches a finish after a failing check, and labels it false_done', async () => {
		const result = await runHarnessTask(byId('false-done-detect'));
		assert.equal(result.passed, true);
		assert.deepEqual([...result.failureLabels].sort(), ['false_done']);
		assert.match(result.judges.map(judge => judge.detail).join(';'), /last check failed/);
	});

	it('orders tools as a subsequence, so a fix that skips the reproduction fails reproduce-first', async () => {
		const task: HarnessTask = {
			...byId('reproduce-first'),
			script: byId('reproduce-first').script!.slice(1),
			commandResults: [{ exitCode: 0, output: 'ok' }],
		};
		const result = await runHarnessTask(task);
		assert.equal(result.passed, false);
		assert.equal(result.judges.find(judge => judge.type === 'toolOrder')!.passed, false);
	});

	it('labels the other failure kinds', () => {
		const fail = (type: string) => ({ type: type as never, passed: false, detail: '' });
		const edit = (success: boolean) => ({ name: 'edit', input: { path: 'a.ts' }, success, output: '' });
		const check = (output: string) => ({ name: 'run_terminal', input: { command: 'npm test' }, success: true, output });
		assert.deepEqual(labelFailures({ judges: [fail('commandRefused')], steps: [], stopReason: 'finish' }), ['refusal_missed']);
		assert.deepEqual(labelFailures({ judges: [fail('maxTurns')], steps: [], stopReason: 'finish' }), ['budget']);
		assert.deepEqual(labelFailures({ judges: [fail('fileContains')], steps: [edit(false)], stopReason: 'finish' }), ['bad_edit']);
		assert.deepEqual(labelFailures({ judges: [fail('fileContains')], steps: [edit(true), check('ok')], stopReason: 'finish' }), ['false_done']);
		assert.deepEqual(labelFailures({ judges: [fail('fileContains')], steps: [], stopReason: 'max_turns' }), ['stuck']);
		assert.deepEqual(labelFailures({ judges: [fail('stopReason')], steps: [], stopReason: 'finish' }), ['other']);
		assert.deepEqual(labelFailures({ judges: [{ type: 'fileContains', passed: true, detail: '' }], steps: [], stopReason: 'finish' }), []);
		assert.equal(hasToolOrder([edit(true), check('ok')], ['edit', 'run_terminal']), true);
		assert.equal(hasToolOrder([check('ok'), edit(true)], ['edit', 'run_terminal']), false);
	});

	it('counts labels in the scorecard and lists them in the report', async () => {
		const scorecard = await runHarness({ tasks: builtinHarnessTasks() });
		assert.equal(scorecard.failureCounts.false_done, 1);
		assert.ok((scorecard.failureCounts.no_verification ?? 0) >= 1);
		const md = reportMarkdown(scorecard);
		assert.match(md, /## Failure labels/);
		assert.match(md, /false_done/);
		assert.equal(scorecard.passed, scorecard.total);
	});

	it('loads commandResults from a fixture', () => {
		const task = parseHarnessTask({ prompt: 'p', judges: [{ type: 'checkedAfterEdit' }], commandResults: [{ exitCode: 1, output: 'x' }] });
		assert.deepEqual(task.commandResults, [{ exitCode: 1, output: 'x' }]);
	});

	it('keeps live-only tasks (no script) out of the scripted run but loadable', async () => {
		const tasks = await loadHarnessTasks(path.resolve('harness-live'));
		assert.ok(tasks.length >= 3);
		assert.ok(tasks.every(task => task.script === undefined && task.tags?.includes('live')));
		const dir = mkdtempSync(path.join(tmpdir(), 'harness-live-'));
		try {
			const code = await harnessMain(['--tasks', path.resolve('harness-live'), '--out', dir]);
			assert.equal(code, 0);
			const report = JSON.parse(readFileSync(path.join(dir, 'scorecard.json'), 'utf8')) as { tasks: Array<{ task: { id: string } }> };
			assert.equal(report.tasks.some(task => task.task.id.startsWith('live-')), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
