import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { scriptModel } from '../src/harness/index.ts';
import { main as metricsMain } from '../src/metrics-report.ts';
import { runAgent } from '../src/runtime.ts';
import {
	aggregateBuildRate,
	buildMetricsFields,
	formatBuildRate,
	formatMetricsSummary,
	summarizeMetrics,
	type MetricsLine,
} from '../src/turn-timing.ts';
import { VerificationTracker, buildTrackingEnabled, classifyBuildCommand } from '../src/verification.ts';

const SRC = '/w/src/a.ts';

function edit(tracker: VerificationTracker, file = SRC): void {
	tracker.afterTool('read_file', { filePath: file }, 'code', false);
	tracker.afterTool('replace_string_in_file', { filePath: file, oldString: 'a', newString: 'b' }, 'ok', false);
}

function terminal(tracker: VerificationTracker, command: string, output: string, failed = false): void {
	tracker.afterTool('run_in_terminal', { command }, output, failed);
}

describe('classifyBuildCommand', () => {
	it('classifies builds, type checks and tests separately', () => {
		const builds = ['npm run build', 'pnpm build', 'yarn build', 'vite build', 'webpack --mode production', 'tsc', 'tsc -p tsconfig.build.json',
			'cargo build --release', 'go build ./...', 'mvn compile', 'mvn -q clean package', './gradlew build', 'make', 'make all',
			'python -m compileall -q .', 'python3 -m py_compile a.py', 'dotnet build', 'cd app && npm run build'];
		for (const command of builds) {
			assert.equal(classifyBuildCommand(command), 'build', command);
		}
		const typechecks = ['tsc --noEmit', 'npx tsc --noEmit -p tsconfig.json', 'npm run typecheck', 'mypy src', 'pyright', 'cargo check', 'go vet ./...', 'python -m mypy .'];
		for (const command of typechecks) {
			assert.equal(classifyBuildCommand(command), 'typecheck', command);
		}
		const tests = ['npm test', 'pytest -q', 'cargo test', 'go test ./...', 'npx vitest --run', 'make test', 'mvn test', 'node --experimental-strip-types --test test/a.test.ts'];
		for (const command of tests) {
			assert.equal(classifyBuildCommand(command), 'test', command);
		}
	});

	it('ignores lint and unrelated commands', () => {
		for (const command of ['eslint src', 'npm run lint', 'ruff check .', 'ls -la', 'git status', 'echo build']) {
			assert.equal(classifyBuildCommand(command), undefined, command);
		}
	});
});

describe('VerificationTracker.lastBuildStatus', () => {
	it('is unknown before any check ran', () => {
		const tracker = new VerificationTracker();
		assert.deepEqual(tracker.lastBuildStatus(), { ok: undefined, kind: undefined, stale: false });
	});

	it('reports a passing build, a failing build and the command that ran', () => {
		const tracker = new VerificationTracker();
		edit(tracker);
		terminal(tracker, 'npm run build', 'error TS2304: Cannot find name x\nexit 2');
		const failed = tracker.lastBuildStatus();
		assert.equal(failed.ok, false);
		assert.equal(failed.kind, 'build');
		assert.equal(failed.command, 'npm run build');
		assert.equal(typeof failed.at, 'number');
		edit(tracker);
		terminal(tracker, 'npm run build', 'built in 2s');
		assert.equal(tracker.lastBuildStatus().ok, true);
	});

	it('lets a later success supersede an earlier failure and a later failure supersede a success', () => {
		const tracker = new VerificationTracker();
		terminal(tracker, 'tsc --noEmit', 'error TS2322');
		assert.equal(tracker.lastBuildStatus().ok, false);
		assert.equal(tracker.lastBuildStatus().kind, 'typecheck');
		terminal(tracker, 'tsc --noEmit', '');
		assert.equal(tracker.lastBuildStatus().ok, true);
		terminal(tracker, 'npm run build', 'exit 1');
		assert.equal(tracker.lastBuildStatus().ok, false);
		assert.equal(tracker.lastBuildStatus().kind, 'build');
	});

	it('marks the status stale after an edit that came after the last check', () => {
		const tracker = new VerificationTracker();
		edit(tracker);
		terminal(tracker, 'npm run build', 'ok');
		assert.equal(tracker.lastBuildStatus().ok, true);
		edit(tracker);
		const stale = tracker.lastBuildStatus();
		assert.equal(stale.ok, undefined);
		assert.equal(stale.stale, true);
		assert.equal(stale.kind, 'build');
		terminal(tracker, 'npm run build', 'ok');
		assert.equal(tracker.lastBuildStatus().ok, true);
	});

	it('does not go stale after an edit to a doc file', () => {
		const tracker = new VerificationTracker();
		terminal(tracker, 'npm run build', 'ok');
		edit(tracker, '/w/README.md');
		assert.equal(tracker.lastBuildStatus().ok, true);
	});

	it('counts get_errors as a diagnostics check', () => {
		const tracker = new VerificationTracker();
		edit(tracker);
		tracker.afterTool('get_errors', { filePaths: [SRC] }, 'No errors found.', false);
		assert.deepEqual([tracker.lastBuildStatus().ok, tracker.lastBuildStatus().kind], [true, 'diagnostics']);
		tracker.afterTool('get_errors', { filePaths: [SRC] }, 'src/a.ts:1:1 error TS2304', false);
		assert.equal(tracker.lastBuildStatus().ok, false);
	});

	it('prefers a build or type check over a test run, and falls back to a test run when there is none', () => {
		const tracker = new VerificationTracker();
		terminal(tracker, 'npm test', 'all passed');
		assert.deepEqual([tracker.lastBuildStatus().ok, tracker.lastBuildStatus().kind], [true, 'test']);
		terminal(tracker, 'tsc --noEmit', 'error TS2322');
		terminal(tracker, 'npm test', 'all passed');
		assert.deepEqual([tracker.lastBuildStatus().ok, tracker.lastBuildStatus().kind], [false, 'typecheck']);
	});

	it('does not count a command the user declined or that was blocked as a failed build', () => {
		const tracker = new VerificationTracker();
		terminal(tracker, 'npm run build', 'run_terminal was not approved', true);
		assert.equal(tracker.lastBuildStatus().ok, undefined);
		terminal(tracker, 'npm run build', 'error TS2304: Cannot find name x', true);
		assert.equal(tracker.lastBuildStatus().ok, false);
	});

	it('ignores lint and commands that are not checks', () => {
		const tracker = new VerificationTracker();
		terminal(tracker, 'eslint src', 'error');
		terminal(tracker, 'ls', 'x');
		assert.equal(tracker.lastBuildStatus().ok, undefined);
	});

	it('reports nothing when TEENVA_BUILD_TRACKING=0', () => {
		const before = process.env.TEENVA_BUILD_TRACKING;
		process.env.TEENVA_BUILD_TRACKING = '0';
		try {
			const tracker = new VerificationTracker();
			terminal(tracker, 'npm run build', 'ok');
			assert.equal(buildTrackingEnabled(), false);
			assert.deepEqual(tracker.lastBuildStatus(), { ok: undefined, kind: undefined, stale: false });
		} finally {
			if (before === undefined) {
				delete process.env.TEENVA_BUILD_TRACKING;
			} else {
				process.env.TEENVA_BUILD_TRACKING = before;
			}
		}
	});

	it('keeps the old nudge behaviour for plain checks', () => {
		const tracker = new VerificationTracker();
		edit(tracker);
		assert.match(tracker.stopNudge(true) ?? '', /have not checked the change since/);
		terminal(tracker, 'python -m compileall -q .', 'ok');
		assert.equal(tracker.stopNudge(true), undefined);
	});
});

describe('buildOk in the metrics line and the live compile rate', () => {
	it('writes true, false or null, plus the kind, and nothing when tracking is off or no tracker exists', () => {
		assert.deepEqual(buildMetricsFields({ ok: true, kind: 'build' }, {}), { buildOk: true, buildKind: 'build' });
		assert.deepEqual(buildMetricsFields({ ok: false, kind: 'typecheck' }, {}), { buildOk: false, buildKind: 'typecheck' });
		assert.deepEqual(buildMetricsFields({ ok: undefined, kind: 'build' }, {}), { buildOk: null, buildKind: 'build' });
		assert.deepEqual(buildMetricsFields({ ok: undefined, kind: undefined }, {}), { buildOk: null });
		assert.deepEqual(buildMetricsFields({ ok: true, kind: 'build' }, { TEENVA_BUILD_TRACKING: '0' }), {});
		assert.deepEqual(buildMetricsFields(undefined, {}), {});
	});

	it('takes the last line that carries buildOk as the end state of a session', () => {
		const lines: MetricsLine[] = [
			{ turn: 1, modelMs: 10, buildOk: false, buildKind: 'build' },
			{ turn: 2, modelMs: 10, buildOk: true, buildKind: 'build' },
		];
		const summary = summarizeMetrics(lines);
		assert.equal(summary.buildOk, true);
		assert.equal(summary.buildKind, 'build');
		assert.match(formatMetricsSummary('s', summary), /build at finish: ok \(build\)/);
		assert.equal(summarizeMetrics([{ turn: 1, modelMs: 1 }]).buildOk, undefined);
		assert.doesNotMatch(formatMetricsSummary('s', summarizeMetrics([{ turn: 1, modelMs: 1 }])), /build at finish/);
		assert.match(summarizeMetrics([{ turn: 1, buildOk: false, buildKind: 'typecheck' }]).findings.join('\n'), /failing typecheck check/);
	});

	it('computes the live compile rate over sessions with a known result and counts the unknown', () => {
		const rate = aggregateBuildRate([{ buildOk: true }, { buildOk: true }, { buildOk: false }, { buildOk: null }, {}]);
		assert.deepEqual(rate, { ok: 2, failed: 1, unknown: 2, rate: 2 / 3 });
		assert.match(formatBuildRate(rate), /67% \(2\/3 sessions.*\), 2 unknown/);
		assert.equal(aggregateBuildRate([{ buildOk: null }]).rate, undefined);
		assert.match(formatBuildRate(aggregateBuildRate([])), /n\/a/);
	});

	it('`npm run metrics` prints the live compile rate across session files', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-metrics-'));
		const write = (name: string, lines: MetricsLine[]) => writeFileSync(path.join(dir, `${name}.metrics.jsonl`), `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
		write('a', [{ turn: 1, modelMs: 5, buildOk: true, buildKind: 'build' }]);
		write('b', [{ turn: 1, modelMs: 5, buildOk: false, buildKind: 'diagnostics' }]);
		write('c', [{ turn: 1, modelMs: 5, buildOk: null }]);
		write('d', [{ turn: 1, modelMs: 5 }]);
		const chunks: string[] = [];
		try {
			assert.equal(await metricsMain([dir], text => { chunks.push(text); }), 0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		assert.match(chunks.join(''), /live compile rate: 50% \(1\/2 sessions.*\), 2 unknown/);
	});
});

describe('standalone runtime reports the build state at finish', () => {
	const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

	async function run(script: Parameters<typeof scriptModel>[0], commandResults: Array<{ exitCode: number; output: string }>) {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/src/a.ts', 'export const a = 1;\n');
		host.files.set('/repo/package.json', '{"scripts":{"build":"tsc"}}\n');
		host.commandResults = commandResults;
		return runAgent({
			profile, host, mode: 'agent', userMessage: 'change a', backoff: async () => {}, harnessTools: true,
			model: scriptModel(script), approve: async () => true,
			guards: { readBeforeEdit: false, referencesBeforeChange: false, requirements: false, review: false, planQuality: false, verify: false },
		});
	}

	const edit = { toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/a.ts', old: 'a = 1', new: 'a = 2' } }] };
	const build = { toolCalls: [{ id: 'b', name: 'run_terminal', input: { command: 'npm run build' } }] };
	const finish = { toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done', files: ['src/a.ts'] } }] };

	it('sets buildOk true after a passing build, false after a failing one', async () => {
		const passed = await run([edit, build, finish], [{ exitCode: 0, output: 'built' }]);
		assert.equal(passed.buildOk, true);
		assert.equal(passed.buildKind, 'build');
		const failed = await run([edit, build, finish], [{ exitCode: 2, output: 'error TS2304: Cannot find name' }]);
		assert.equal(failed.buildOk, false);
	});

	it('sets buildOk null when no check ran or an edit came after the last build', async () => {
		const none = await run([edit, finish], []);
		assert.equal(none.buildOk, null);
		const edit2 = { toolCalls: [{ id: 'e2', name: 'edit', input: { path: 'src/a.ts', old: 'a = 2', new: 'a = 3' } }] };
		const stale = await run([edit, build, edit2, finish], [{ exitCode: 0, output: 'built' }]);
		assert.equal(stale.buildOk, null);
		assert.equal(stale.buildKind, 'build');
	});

	it('leaves the fields out when TEENVA_BUILD_TRACKING=0', async () => {
		const before = process.env.TEENVA_BUILD_TRACKING;
		process.env.TEENVA_BUILD_TRACKING = '0';
		try {
			const result = await run([edit, build, finish], [{ exitCode: 0, output: 'built' }]);
			assert.equal(result.buildOk, undefined);
			assert.equal(result.buildKind, undefined);
		} finally {
			if (before === undefined) {
				delete process.env.TEENVA_BUILD_TRACKING;
			} else {
				process.env.TEENVA_BUILD_TRACKING = before;
			}
		}
	});
});
