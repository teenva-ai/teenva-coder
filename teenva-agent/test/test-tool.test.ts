import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { definitionsNamed, TOOL_DEFINITIONS, toolSwitchOn } from '../src/tool-definitions.ts';
import { CHECK_TOOL_NAMES, VerificationTracker } from '../src/verification.ts';
import {
	buildTestArgv,
	detectJsRunner,
	detectPackageManager,
	displayCommand,
	mapTests,
	nameMatches,
	parsePorcelain,
	planRunner,
	runTestsTool,
	safeRelativePath,
	summarizeOutput,
	validatePattern,
	type Argv,
	type RunnerPlan,
	type TestToolHost,
} from '../src/test-tool.ts';
import type { AgentModel, ModelProfile } from '../src/types.ts';

const profile: ModelProfile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

function fakeHost(files: Record<string, string>, changed: string[], runs: Argv[], reply: { exitCode: number; output: string }): TestToolHost {
	return {
		root: '/w',
		listFiles: async () => Object.entries(files).map(([filePath, content]) => ({ path: filePath, content })),
		exists: async relative => relative in files,
		read: async relative => files[relative],
		changedFiles: async () => changed,
		run: async (argv, cwd) => {
			runs.push({ file: argv.file, args: [...argv.args, `@cwd=${cwd}`] });
			return reply;
		},
	};
}

describe('runner detection', () => {
	it('reads the runner from package.json scripts and dependencies', () => {
		assert.equal(detectJsRunner({ scripts: { test: 'vitest run' } })?.kind, 'vitest');
		assert.equal(detectJsRunner({ scripts: { test: 'jest --ci' } })?.kind, 'jest');
		assert.equal(detectJsRunner({ devDependencies: { mocha: '1' } })?.kind, 'mocha');
		assert.deepEqual(detectJsRunner({ scripts: { test: 'node --experimental-strip-types --test test/*.test.ts' } }), { kind: 'node-test', manifestFlags: ['--experimental-strip-types'] });
		assert.equal(detectJsRunner({ scripts: { test: 'ava' } })?.kind, 'npm-script');
		assert.equal(detectJsRunner({}), undefined);
	});

	it('picks the package manager from the lockfile', () => {
		assert.equal(detectPackageManager(name => name === 'pnpm-lock.yaml'), 'pnpm');
		assert.equal(detectPackageManager(name => name === 'yarn.lock'), 'yarn');
		assert.equal(detectPackageManager(name => name === 'bun.lockb'), 'bun');
		assert.equal(detectPackageManager(() => false), 'npm');
	});

	it('finds the nearest manifest for each language', async () => {
		const files: Record<string, string> = {
			'package.json': '{"scripts":{"test":"vitest"}}',
			'pnpm-lock.yaml': '',
			'packages/api/package.json': '{"devDependencies":{"jest":"29"}}',
			'svc/go.mod': 'module x',
			'py/pytest.ini': '',
			'rs/Cargo.toml': '[package]',
		};
		const fs = { exists: async (rel: string) => rel in files, read: async (rel: string) => files[rel] };
		assert.deepEqual(await planRunner('src/a.ts', fs), { kind: 'vitest', cwd: '', packageManager: 'pnpm', manifestFlags: [] });
		assert.equal((await planRunner('packages/api/src/x.ts', fs))?.kind, 'jest');
		assert.equal((await planRunner('packages/api/src/x.ts', fs))?.cwd, 'packages/api');
		assert.equal((await planRunner('svc/handler.go', fs))?.kind, 'go');
		assert.equal((await planRunner('py/app/m.py', fs))?.kind, 'pytest');
		assert.equal((await planRunner('rs/src/lib.rs', fs))?.kind, 'cargo');
		assert.equal(await planRunner('README.md', fs), undefined);
	});

	it('runs Python tests in a project without a manifest', async () => {
		const files: Record<string, string> = {
			'library/fines.py': 'def fine(): return 0',
			'tests/__init__.py': '',
			'tests/test_fines.py': 'import unittest\nfrom library.fines import fine\n',
			'checks/test_plain.py': 'def test_ok():\n    assert True\n',
			'svc/tests/test_api.py': 'import pytest\nfrom api import app\n',
			'pkg/__init__.py': '',
			'pkg/tests/test_mod.py': 'import unittest\nfrom pkg.mod import x\n',
			'plain/tests/test_mod.py': 'import unittest\nfrom plain.mod import x\n',
		};
		const fs = { exists: async (rel: string) => rel in files, read: async (rel: string) => files[rel] };
		const at = async (file: string) => { const found = await planRunner(file, fs); return [found?.kind, found?.cwd]; };
		assert.deepEqual(await at('tests/test_fines.py'), ['unittest', '']);
		assert.deepEqual(await at('checks/test_plain.py'), ['pytest', '']);
		assert.deepEqual(await at('svc/tests/test_api.py'), ['pytest', 'svc']);
		assert.deepEqual(await at('pkg/tests/test_mod.py'), ['unittest', '']);
		assert.deepEqual(await at('plain/tests/test_mod.py'), ['unittest', '']);
		const runs: Argv[] = [];
		const ok = { exitCode: 0, output: 'Ran 5 tests in 0.01s\n\nOK\n' };
		for (const named of ['library/fines.py', 'tests/test_fines.py']) {
			const result = await runTestsTool({ files: [named] }, fakeHost(files, [], runs, ok));
			assert.equal(result.success, true, result.output);
			assert.deepEqual(runs.pop()?.args.slice(0, 3), ['-m', 'unittest', 'tests.test_fines']);
		}
	});

	it('says that the runner is missing, not the test file', async () => {
		const result = await runTestsTool({ files: ['test/a.test.js'] }, fakeHost({ 'test/a.test.js': '' }, [], [], { exitCode: 0, output: '' }));
		assert.match(result.output, /test\/a\.test\.js exists, but no test runner was found/);
	});
});

describe('mapping changed files to tests', () => {
	it('maps by name for each language convention', () => {
		const tests = ['src/foo.test.ts', 'src/__tests__/bar.spec.ts', 'tests/test_baz.py', 'pkg/qux_test.go', 'src/other/index.test.ts', 'test/util.test.ts'];
		assert.deepEqual(nameMatches('src/foo.ts', tests), ['src/foo.test.ts']);
		assert.deepEqual(nameMatches('src/bar.ts', tests), ['src/__tests__/bar.spec.ts']);
		assert.deepEqual(nameMatches('app/baz.py', tests), ['tests/test_baz.py']);
		assert.deepEqual(nameMatches('src/index.ts', tests), [], 'a generic name must sit beside its test');
		assert.deepEqual(nameMatches('src/other/index.ts', tests), ['src/other/index.test.ts']);
		assert.deepEqual(nameMatches('src/foo.test.ts', tests), ['src/foo.test.ts']);
	});

	it('finds tests that import a changed file through the import graph, with hop distance', async () => {
		const files = [
			{ path: 'src/core.ts', content: 'export const a = 1;' },
			{ path: 'src/service.ts', content: "import { a } from './core.ts';\nexport const b = a;" },
			{ path: 'test/service.test.ts', content: "import { b } from '../src/service.ts';" },
			{ path: 'test/direct.test.ts', content: "import { a } from '../src/core';" },
			{ path: 'test/unrelated.test.ts', content: "import { z } from '../src/z.ts';" },
			{ path: 'src/z.ts', content: '' },
		];
		const mapping = await mapTests({ files, changed: ['src/core.ts'] });
		assert.deepEqual([...mapping.tests].sort(), ['test/direct.test.ts', 'test/service.test.ts']);
		assert.match(mapping.reasons.get('test/service.test.ts') ?? '', /2 hops/);
		assert.deepEqual(mapping.unmapped, []);
	});

	it('uses the code index importers when the host has them, instead of scanning', async () => {
		const files = [
			{ path: 'src/a.ts', content: '' },
			{ path: 'test/x.test.ts', content: 'no import here' },
		];
		const mapping = await mapTests({ files, changed: ['src/a.ts'], importersOf: async () => ['test/x.test.ts'] });
		assert.deepEqual(mapping.tests, ['test/x.test.ts']);
		assert.match(mapping.reasons.get('test/x.test.ts') ?? '', /code index/);
	});

	it('maps a Go file to the test files of its package and python imports to tests', async () => {
		const files = [
			{ path: 'svc/h.go', content: '' },
			{ path: 'svc/h_test.go', content: '' },
			{ path: 'app/pricing.py', content: '' },
			{ path: 'tests/test_cart.py', content: 'from app.pricing import total' },
		];
		const mapping = await mapTests({ files, changed: ['svc/h.go', 'app/pricing.py'] });
		assert.deepEqual([...mapping.tests].sort(), ['svc/h_test.go', 'tests/test_cart.py']);
	});

	it('reports a source file that no test reaches', async () => {
		const mapping = await mapTests({ files: [{ path: 'src/lonely.ts', content: '' }], changed: ['src/lonely.ts'] });
		assert.deepEqual(mapping.tests, []);
		assert.deepEqual(mapping.unmapped, ['src/lonely.ts']);
	});
});

describe('command building', () => {
	const plan = (kind: RunnerPlan['kind'], extra: Partial<RunnerPlan> = {}): RunnerPlan => ({ kind, cwd: '', manifestFlags: [], ...extra });

	it('builds an argv per runner and package manager', () => {
		assert.deepEqual(buildTestArgv({ plan: plan('vitest'), testFiles: ['a.test.ts'] }), { file: 'npx', args: ['--no-install', 'vitest', 'run', 'a.test.ts'] });
		assert.deepEqual(buildTestArgv({ plan: plan('vitest', { packageManager: 'pnpm' }), testFiles: ['a.test.ts'], pattern: 'adds' }), { file: 'pnpm', args: ['exec', 'vitest', 'run', 'a.test.ts', '-t', 'adds'] });
		assert.deepEqual(buildTestArgv({ plan: plan('jest', { packageManager: 'yarn' }), testFiles: ['a.test.js'] }), { file: 'yarn', args: ['jest', '--runTestsByPath', 'a.test.js'] });
		assert.deepEqual(buildTestArgv({ plan: plan('mocha', { packageManager: 'bun' }), testFiles: ['t.js'], pattern: 'x' }), { file: 'bun', args: ['x', 'mocha', '--grep', 'x', 't.js'] });
		assert.deepEqual(buildTestArgv({ plan: plan('node-test', { manifestFlags: ['--experimental-strip-types'] }), testFiles: ['t.test.ts'] }), { file: 'node', args: ['--experimental-strip-types', '--test', 't.test.ts'] });
		assert.deepEqual(buildTestArgv({ plan: plan('pytest'), testFiles: ['tests/test_a.py'], pattern: 'cart', platform: 'linux' }), { file: 'python3', args: ['-m', 'pytest', '-q', 'tests/test_a.py', '-k', 'cart'] });
		assert.deepEqual(buildTestArgv({ plan: plan('unittest'), testFiles: ['tests/test_a.py'], platform: 'win32' }), { file: 'python', args: ['-m', 'unittest', 'tests.test_a'] });
		assert.deepEqual(buildTestArgv({ plan: plan('go'), testFiles: [], packages: ['svc', ''], pattern: 'TestA' }), { file: 'go', args: ['test', '-run', 'TestA', './svc', './'] });
		assert.deepEqual(buildTestArgv({ plan: plan('cargo'), testFiles: ['smoke'], pattern: 'adds' }), { file: 'cargo', args: ['test', '--test', 'smoke', '--', 'adds'] });
	});

	it('keeps model text out of flag position', () => {
		assert.equal(safeRelativePath('--config=evil.js'), undefined);
		assert.equal(safeRelativePath('-x'), undefined);
		assert.equal(safeRelativePath('../outside.ts'), undefined);
		assert.equal(safeRelativePath('/etc/passwd'), undefined);
		assert.equal(safeRelativePath('a/b\nc'), undefined);
		assert.equal(safeRelativePath('./src/a.ts'), 'src/a.ts');
		assert.deepEqual(validatePattern('--bail'), { error: 'pattern must not start with "-"; it is a test name filter, not a flag' });
		assert.equal(validatePattern('adds $(rm -rf /) up'), 'adds $(rm -rf /) up');
		assert.deepEqual(validatePattern('x'.repeat(200)), { error: 'pattern is longer than 120 characters' });
		// Display quoting only. The pattern stays one argv entry.
		assert.equal(displayCommand({ file: 'npx', args: ['vitest', '-t', "it's $(x)"] }), "npx vitest -t 'it'\\''s $(x)'");
	});
});

describe('output parsing', () => {
	it('reads counts and first failures for each runner', () => {
		const vitest = summarizeOutput('vitest', ' FAIL  src/a.test.ts > adds\nAssertionError: expected 3 to be 4\n Test Files  1 failed (1)\n      Tests  1 failed | 4 passed (5)\n');
		assert.deepEqual([vitest.failed, vitest.passed], [1, 4]);
		assert.match(vitest.failures[0]!, /FAIL.*adds/);
		const jest = summarizeOutput('jest', 'Tests:       2 failed, 8 passed, 10 total\n');
		assert.deepEqual([jest.failed, jest.passed, jest.total], [2, 8, 10]);
		const node = summarizeOutput('node-test', 'ℹ tests 12\nℹ pass 11\nℹ fail 1\nnot ok 3 - adds\n');
		assert.deepEqual([node.passed, node.failed], [11, 1]);
		assert.equal(node.failures[0], 'not ok 3 - adds');
		const mocha = summarizeOutput('mocha', '  5 passing (10ms)\n  2 failing\n');
		assert.deepEqual([mocha.passed, mocha.failed], [5, 2]);
		const pytest = summarizeOutput('pytest', 'E   assert 1 == 2\n=== 1 failed, 3 passed in 0.12s ===\n');
		assert.deepEqual([pytest.failed, pytest.passed], [1, 3]);
		assert.match(pytest.failures[0]!, /assert 1 == 2/);
		const unittest = summarizeOutput('unittest', 'Ran 6 tests in 0.01s\n\nFAILED (failures=2)\n');
		assert.deepEqual([unittest.failed, unittest.passed], [2, 4]);
		const go = summarizeOutput('go', '--- FAIL: TestA (0.00s)\n--- PASS: TestB (0.00s)\nFAIL\tpkg\t0.1s\n');
		assert.deepEqual([go.failed, go.passed], [1, 1]);
		const cargo = summarizeOutput('cargo', 'test result: FAILED. 5 passed; 1 failed; 0 ignored\n');
		assert.deepEqual([cargo.failed, cargo.passed], [1, 5]);
	});

	it('parses porcelain -z, skipping deletions and the old name of a rename', () => {
		assert.deepEqual(parsePorcelain(' M src/a.ts\0?? new file.ts\0R  new.ts\0old.ts\0 D gone.ts\0'), ['src/a.ts', 'new file.ts', 'new.ts']);
	});
});

describe('runTestsTool', () => {
	const files = {
		'package.json': '{"scripts":{"test":"vitest run"}}',
		'package-lock.json': '{}',
		'src/calc.ts': 'export const add = (a: number, b: number) => a + b;',
		'src/calc.test.ts': "import { add } from './calc.ts';",
		'src/solo.ts': '',
	};

	it('runs only the tests related to the changed files and reports a pass', async () => {
		const runs: Argv[] = [];
		const result = await runTestsTool({}, fakeHost(files, ['src/calc.ts'], runs, { exitCode: 0, output: ' Tests  3 passed (3)\n' }));
		assert.equal(result.success, true);
		assert.deepEqual(runs, [{ file: 'npx', args: ['--no-install', 'vitest', 'run', 'src/calc.test.ts', '@cwd='] }]);
		assert.match(result.output, /Result: PASSED, 0 failed, 3 passed \(exit 0\)/);
		assert.match(result.output, /src\/calc\.test\.ts \(name of src\/calc\.ts\)/);
	});

	it('fails with the first failing assertion and a clipped tail', async () => {
		const runs: Argv[] = [];
		const output = ` FAIL  src/calc.test.ts > adds\nAssertionError: expected 3 to be 4\n${'noise\n'.repeat(2_000)} Tests  1 failed | 2 passed (3)\n`;
		const result = await runTestsTool({ files: ['src/calc.ts'], changed: false }, fakeHost(files, [], runs, { exitCode: 1, output }));
		assert.equal(result.success, false);
		assert.match(result.output, /Result: FAILED, 1 failed, 2 passed \(exit 1\)/);
		assert.match(result.output, /1\. FAIL\s+src\/calc\.test\.ts > adds/);
		assert.ok(result.output.length < 6_000, `output was ${result.output.length}`);
	});

	it('does not claim success when no test ran', async () => {
		const runs: Argv[] = [];
		const none = await runTestsTool({}, fakeHost(files, ['src/solo.ts'], runs, { exitCode: 0, output: '' }));
		assert.equal(none.success, false);
		assert.match(none.output, /No tests were run/);
		assert.equal(runs.length, 0);
		const empty = await runTestsTool({ files: ['src/calc.ts'] }, fakeHost(files, [], runs, { exitCode: 0, output: ' Tests  0 passed (0)\n' }));
		assert.equal(empty.success, false);
		assert.match(empty.output, /NO TESTS RAN/);
		const noChange = await runTestsTool({}, fakeHost(files, [], runs, { exitCode: 0, output: '' }));
		assert.equal(noChange.success, false);
		assert.match(noChange.output, /no changed files/);
	});

	it('refuses flag-looking files and patterns before anything runs', async () => {
		const runs: Argv[] = [];
		const host = fakeHost(files, [], runs, { exitCode: 0, output: '' });
		const flag = await runTestsTool({ files: ['--config=evil.js'] }, host);
		assert.equal(flag.success, false);
		assert.match(flag.output, /must be workspace-relative paths/);
		const pattern = await runTestsTool({ pattern: '--bail' }, host);
		assert.equal(pattern.success, false);
		assert.match(pattern.output, /not a flag/);
		assert.equal(runs.length, 0);
	});

	it('passes a pattern as the value of -t over the whole suite when no files are given', async () => {
		const runs: Argv[] = [];
		const result = await runTestsTool({ pattern: 'adds' }, fakeHost(files, [], runs, { exitCode: 0, output: ' Tests  1 passed (1)\n' }));
		assert.equal(result.success, true);
		assert.deepEqual(runs[0]?.args, ['--no-install', 'vitest', 'run', '-t', 'adds', '@cwd=']);
	});

	it('runs from the package directory in a monorepo', async () => {
		const runs: Argv[] = [];
		const mono = {
			'package.json': '{}',
			'packages/api/package.json': '{"scripts":{"test":"jest"}}',
			'packages/api/src/a.ts': '',
			'packages/api/src/a.test.ts': '',
		};
		await runTestsTool({ files: ['packages/api/src/a.ts'] }, fakeHost(mono, [], runs, { exitCode: 0, output: 'Tests:       1 passed, 1 total\n' }));
		assert.deepEqual(runs[0], { file: 'npx', args: ['--no-install', 'jest', '--runTestsByPath', 'src/a.test.ts', '@cwd=packages/api'] });
	});
});

describe('run_tests in the agent loop', () => {
	function scripted(name: string, input: unknown, seen: string[]): AgentModel {
		return {
			async complete(request) {
				seen.push(...request.tools.map(tool => tool.name));
				if (request.messages.some(message => message.toolCallId === 't')) {
					return { text: 'done' };
				}
				return { toolCalls: [{ id: 't', name, input }] };
			},
		};
	}

	function workspace(root: string): MemoryHost {
		const host = new MemoryHost(root);
		host.files.set(`${root}/package.json`, '{"scripts":{"test":"vitest run"}}');
		host.files.set(`${root}/src/a.ts`, 'export const a = 1;');
		host.files.set(`${root}/src/a.test.ts`, "import { a } from './a.ts';");
		return host;
	}

	it('runs related tests through runArgv, merges git status with files written, and never opens a shell', async () => {
		const host = workspace('/rt-agent');
		host.argvResults.push({ exitCode: 0, output: ' M src/a.ts\0' });
		host.argvResults.push({ exitCode: 0, output: ' Tests  2 passed (2)\n' });
		const seen: string[] = [];
		const result = await runAgent({ profile, host, mode: 'agent', backoff: async () => {}, userMessage: 'test it', model: scripted('run_tests', {}, seen) });
		assert.ok(seen.includes('run_tests'));
		assert.deepEqual(host.argv[0], { file: 'git', args: ['status', '--porcelain', '-z', '-uall'] });
		assert.deepEqual(host.argv[1], { file: 'npx', args: ['--no-install', 'vitest', 'run', 'src/a.test.ts'] });
		assert.equal(host.commands.length, 0);
		assert.match(result.messages.map(message => message.content).join('\n'), /Result: PASSED/);
	});

	it('accepts an absolute path inside the workspace, as search and read results show it', async () => {
		const host = workspace('/rt-abs');
		host.argvResults.push({ exitCode: 0, output: '' });
		host.argvResults.push({ exitCode: 0, output: ' Tests  2 passed (2)\n' });
		const result = await runAgent({ profile, host, mode: 'agent', backoff: async () => {}, userMessage: 'test it', model: scripted('run_tests', { files: ['/rt-abs/src/a.ts'] }, []) });
		const text = result.messages.map(message => message.content).join('\n');
		assert.doesNotMatch(text, /run_tests refused/);
		assert.match(text, /Result: PASSED/);
	});

	it('is not offered, and not run, in ask and plan mode', async () => {
		for (const mode of ['ask', 'plan'] as const) {
			const host = workspace(`/rt-${mode}`);
			const seen: string[] = [];
			const result = await runAgent({ profile, host, mode, backoff: async () => {}, userMessage: 'test', model: scripted('run_tests', { files: ['src/a.ts'] }, seen) });
			assert.equal(seen.includes('run_tests'), false, mode);
			assert.equal(host.argv.length, 0);
			assert.match(result.messages.map(message => message.content).join('\n'), /Unknown tool|not available/);
		}
	});

	it('is counted as a test tool by the verification tracker', () => {
		assert.ok(CHECK_TOOL_NAMES.has('run_tests'));
		const tracker = new VerificationTracker();
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'Edited', false);
		assert.ok(tracker.stopNudge(true));
		tracker.afterTool('run_tests', {}, 'run_tests: vitest\nResult: PASSED, 0 failed, 2 passed (exit 0)', false);
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('can be switched off with TEENVA_RUN_TESTS=0', () => {
		assert.equal(toolSwitchOn('run_tests', {}), true);
		assert.equal(toolSwitchOn('run_tests', { TEENVA_RUN_TESTS: '0' }), false);
		const previous = process.env.TEENVA_RUN_TESTS;
		process.env.TEENVA_RUN_TESTS = 'off';
		try {
			assert.equal(definitionsNamed(['run_tests', 'search']).map(tool => tool.name).join(), 'search');
		} finally {
			if (previous === undefined) {
				delete process.env.TEENVA_RUN_TESTS;
			} else {
				process.env.TEENVA_RUN_TESTS = previous;
			}
		}
		assert.ok(TOOL_DEFINITIONS.some(tool => tool.name === 'run_tests'));
	});
});
