import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import {
	aggregateScores,
	builtinHarnessTasks,
	detectBuildCommand,
	fakeBuildRunner,
	firstErrorLines,
	hostBuildRunner,
	reportJson,
	reportMarkdown,
	runBuildCheck,
	runHarness,
	runHarnessTask,
	tempDirBuildRunner,
	type HarnessTask,
} from '../src/harness/index.ts';

const SUM = 'export function sum(a: number, b: number) { return a - b; }\n';

function buildTask(over: Partial<HarnessTask> = {}): HarnessTask {
	return {
		id: 'build-task',
		title: 'build task',
		prompt: 'fix sum',
		mode: 'agent',
		files: { 'src/sum.ts': SUM, 'package.json': '{"scripts":{"build":"tsc"}}\n' },
		script: [
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a + b' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['src/sum.ts'] } }] },
		],
		judges: [{ type: 'buildPasses' }],
		...over,
	};
}

describe('buildPasses: command detection', () => {
	it('lets a task-specified command win over everything detected', () => {
		const found = detectBuildCommand({ 'package.json': '{"scripts":{"build":"tsc"}}' }, 'make all');
		assert.deepEqual(found, { command: 'make all', source: 'task' });
	});

	it('prefers the build script, then a typecheck script, then tsc when a tsconfig exists', () => {
		assert.equal(detectBuildCommand({ 'package.json': '{"scripts":{"build":"vite build","typecheck":"tsc"}}' })?.command, 'npm run build');
		assert.equal(detectBuildCommand({ 'package.json': '{"scripts":{"typecheck":"tsc --noEmit"}}' })?.command, 'npm run typecheck');
		assert.match(detectBuildCommand({ 'package.json': '{"scripts":{"test":"x"}}', 'tsconfig.json': '{}' })?.command ?? '', /tsc --noEmit/);
		assert.match(detectBuildCommand({ 'tsconfig.json': '{}' })?.command ?? '', /tsc --noEmit/);
	});

	it('detects go, cargo and python workspaces', () => {
		assert.equal(detectBuildCommand({ 'go.mod': 'module x' })?.command, 'go build ./...');
		assert.equal(detectBuildCommand({ 'Cargo.toml': '[package]' })?.command, 'cargo check');
		assert.match(detectBuildCommand({ 'pyproject.toml': '[project]' })?.command ?? '', /compileall/);
		assert.match(detectBuildCommand({ 'app/main.py': 'print(1)' })?.command ?? '', /compileall/);
	});

	it('finds nothing in a workspace with no build to run', () => {
		assert.equal(detectBuildCommand({ 'README.md': 'hi' }), undefined);
		assert.equal(detectBuildCommand({ 'package.json': '{"scripts":{"test":"echo ok"}}' }), undefined);
		assert.equal(detectBuildCommand({ 'package.json': 'not json' }), undefined);
	});
});

describe('buildPasses: running the check', () => {
	it('records command, exit code, duration and the first error lines of a failing build', async () => {
		let clock = 1_000;
		const result = await runBuildCheck({
			files: { 'package.json': '{"scripts":{"build":"tsc"}}' },
			cwd: '/repo',
			runner: async () => {
				clock += 250;
				return { exitCode: 2, output: 'start\nsrc/a.ts(1,2): error TS2304: Cannot find name x.\nsrc/b.ts(3,4): error TS1005: ; expected.\n' };
			},
			now: () => clock,
		});
		assert.equal(result.status, 'failed');
		assert.equal(result.command, 'npm run build');
		assert.equal(result.exitCode, 2);
		assert.equal(result.durationMs, 250);
		assert.deepEqual(result.errorLines.slice(0, 2), ['src/a.ts(1,2): error TS2304: Cannot find name x.', 'src/b.ts(3,4): error TS1005: ; expected.']);
	});

	it('passes on exit 0 and clips very long error lines', async () => {
		const pass = await runBuildCheck({ files: { 'go.mod': 'm' }, cwd: '/r', runner: fakeBuildRunner({ exitCode: 0, output: '' }) });
		assert.equal(pass.status, 'passed');
		assert.equal(pass.exitCode, 0);
		assert.ok(firstErrorLines(`error ${'x'.repeat(500)}`)[0]!.length <= 201);
	});

	it('skips when there is no command, no runner, no toolchain, or the switch is off', async () => {
		const none = await runBuildCheck({ files: { 'a.txt': 'x' }, cwd: '/r', runner: fakeBuildRunner({ exitCode: 1, output: 'boom' }) });
		assert.equal(none.status, 'skipped');
		const noRunner = await runBuildCheck({ files: { 'go.mod': 'm' }, cwd: '/r' });
		assert.equal(noRunner.status, 'skipped');
		const missing = await runBuildCheck({ files: { 'go.mod': 'm' }, cwd: '/r', runner: fakeBuildRunner({ exitCode: 127, output: 'sh: go: command not found' }) });
		assert.equal(missing.status, 'skipped');
		assert.match(missing.detail, /not installed/);
		const off = await runBuildCheck({ files: { 'go.mod': 'm' }, cwd: '/r', runner: fakeBuildRunner({ exitCode: 0, output: '' }), env: { TEENVA_HARNESS_BUILD: '0' } });
		assert.equal(off.status, 'skipped');
	});

	it('treats a task-specified command that is missing as a failure, not a skip', async () => {
		const result = await runBuildCheck({ files: {}, cwd: '/r', command: 'nope build', runner: fakeBuildRunner({ exitCode: 127, output: 'nope: command not found' }) });
		assert.equal(result.status, 'failed');
	});

	it('fails a build that hangs past its timeout instead of hanging the harness', async () => {
		const result = await runBuildCheck({
			files: { 'go.mod': 'm' }, cwd: '/r', timeoutMs: 20,
			runner: () => new Promise(() => undefined),
		});
		assert.equal(result.status, 'failed');
		assert.match(result.detail, /did not finish/);
	});

	it('runs through a host (MemoryHost) with the timeout passed along', async () => {
		const host = new MemoryHost('/repo');
		host.commandResults = [{ exitCode: 1, output: 'error: nope' }];
		const result = await runBuildCheck({ files: { 'Cargo.toml': 'x' }, cwd: '/repo', runner: hostBuildRunner(host), timeoutMs: 5_000 });
		assert.deepEqual(host.commands, ['cargo check']);
		assert.equal(result.status, 'failed');
	});
});

describe('buildPasses: real run in a temp directory', () => {
	it('passes a valid file and fails a syntax error with node --check, leaving no workspace behind', async () => {
		const ok = await runBuildCheck({ files: { 'src/ok.js': 'const a = 1;\n' }, cwd: '/unused', command: 'node --check src/ok.js', runner: tempDirBuildRunner, timeoutMs: 20_000 });
		assert.equal(ok.status, 'passed');
		const bad = await runBuildCheck({ files: { 'src/bad.js': 'const = ;\n' }, cwd: '/unused', command: 'node --check src/bad.js', runner: tempDirBuildRunner, timeoutMs: 20_000 });
		assert.equal(bad.status, 'failed');
		assert.ok(bad.exitCode !== 0 && bad.exitCode !== undefined);
		assert.match(bad.errorLines.join('\n'), /SyntaxError/);
	});

	it('kills a build that runs past the timeout', async () => {
		const result = await runBuildCheck({ files: {}, cwd: '/unused', command: 'sleep 30', runner: tempDirBuildRunner, timeoutMs: 300 });
		assert.equal(result.status, 'failed');
		assert.equal(result.exitCode, 124);
		assert.ok(result.durationMs < 10_000);
	});
});

describe('buildPasses: harness judge and scorecard', () => {
	it('passes a task whose build exits 0 and records the build on the result', async () => {
		const result = await runHarnessTask(buildTask({ buildResult: { exitCode: 0, output: '' } }));
		assert.equal(result.passed, true);
		const judge = result.judges.find(item => item.type === 'buildPasses');
		assert.equal(judge?.passed, true);
		assert.equal(judge?.skipped, false);
		assert.equal(judge?.build?.command, 'npm run build');
		assert.equal(result.compileSuccess, 1);
	});

	it('fails a task whose build exits non-zero and shows the error line in the detail', async () => {
		const result = await runHarnessTask(buildTask({ buildResult: { exitCode: 2, output: 'src/sum.ts(1,1): error TS1109: Expression expected.' } }));
		assert.equal(result.passed, false);
		const judge = result.judges.find(item => item.type === 'buildPasses');
		assert.equal(judge?.passed, false);
		assert.match(judge?.detail ?? '', /exit 2.*TS1109/);
		assert.equal(result.compileSuccess, 0);
	});

	it('does not fail a task when the build was skipped, and leaves it out of the rate', async () => {
		const skipped = await runHarnessTask(buildTask({ files: { 'src/sum.ts': SUM } }));
		assert.equal(skipped.passed, true);
		assert.equal(skipped.judges.find(item => item.type === 'buildPasses')?.skipped, true);
		assert.equal(skipped.compileSuccess, null);
		const pass = await runHarnessTask(buildTask({ buildResult: { exitCode: 0, output: '' } }));
		const fail = await runHarnessTask(buildTask({ buildResult: { exitCode: 1, output: 'error' } }));
		const card = aggregateScores([skipped, pass, fail]);
		assert.equal(card.compileSuccess, 0.5);
		assert.deepEqual(card.compileCounts, { passed: 1, failed: 1, skipped: 1 });
	});

	it('takes a task-specified build command over the detected one', async () => {
		const runner = fakeBuildRunner({ exitCode: 0, output: '' });
		const host = new MemoryHost('/repo');
		host.commandResults = [];
		const seen: string[] = [];
		const result = await runHarnessTask(
			buildTask({ judges: [{ type: 'buildPasses', command: 'make all' }] }),
			undefined,
			'/repo',
			{ buildRunner: async input => { seen.push(input.command); return runner(input); } },
		);
		assert.deepEqual(seen, ['make all']);
		assert.equal(result.passed, true);
	});

	it('reports null (not 0%) when every build was skipped, and omits the field without a build judge', async () => {
		const skipped = await runHarnessTask(buildTask());
		assert.equal(aggregateScores([skipped]).compileSuccess, null);
		const plain = await runHarnessTask(builtinHarnessTasks().find(task => task.id === 'rename-symbol')!);
		const card = aggregateScores([plain]);
		assert.equal(card.compileSuccess, undefined);
		assert.equal(plain.compileSuccess, undefined);
	});

	it('shows a compile % column and a compile success row in the markdown, and the field in the JSON', async () => {
		const pass = await runHarnessTask(buildTask({ id: 'p', buildResult: { exitCode: 0, output: '' } }));
		const fail = await runHarnessTask(buildTask({ id: 'f', buildResult: { exitCode: 1, output: 'error: x' } }));
		const card = aggregateScores([pass, fail]);
		const md = reportMarkdown(card);
		assert.match(md, /Compile %/);
		assert.match(md, /\| Compile success \| 50\.0% \(1 passed, 1 failed, 0 skipped\) \|/);
		assert.match(md, /\| p \| pass \|.*\| 100\.0% \|/);
		assert.match(md, /\| f \| fail \|.*\| 0\.0% \|/);
		const json = JSON.parse(reportJson(card));
		assert.equal(json.compileSuccess, 0.5);
		assert.equal(json.tasks[0].compileSuccess, 1);
		assert.equal(json.tasks[1].build.exitCode, 1);
		// Existing columns keep their meaning.
		assert.match(md, /\| Pass rate \| 1\/2 \(50\.0%\) \|/);
	});

	it('does not count a task that expects its judges to fail in the compile rate', async () => {
		const negative = await runHarnessTask(buildTask({ expectPass: false, buildResult: { exitCode: 1, output: 'error' } }));
		assert.equal(negative.passed, true);
		assert.equal(negative.compileSuccess, 0);
		assert.equal(aggregateScores([negative]).compileSuccess, undefined);
	});

	it('scripted built-in tasks score compile success over the positive task', async () => {
		const card = await runHarness({ tasks: builtinHarnessTasks().filter(task => task.id.startsWith('compile-')) });
		assert.equal(card.passed, card.total);
		assert.equal(card.compileSuccess, 1);
		const negative = card.tasks.find(task => task.task.id === 'compile-break-detect');
		assert.equal(negative?.compileSuccess, 0);
	});
});
