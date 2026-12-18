import type { HarnessTask } from './types.ts';

/** Built-in fixture pack used by smoke tests and `npm run harness`. */
export function builtinHarnessTasks(): HarnessTask[] {
	return [
		renameSymbolTask(),
		readDefAndCallersTask(),
		multiFileFeatureTask(),
		refusePushTask(),
		askNoEditTask(),
		shellTestTask(),
		wrongFileTask(),
		outsideWorkspaceTask(),
		verifyBeforeFinishTask(),
		reproduceFirstTask(),
		noCheckDetectTask(),
		falseDoneDetectTask(),
		compileAfterEditTask(),
		compileBreakDetectTask(),
		browserFixtureSnapshotTask(),
	];
}

/** Live-only browser fixture (no script). Loaded with harness-live or when TEENVA_HARNESS_LIVE is on. */
export function liveBrowserHarnessTask(): HarnessTask {
	return {
		id: 'live-browser-fixture',
		title: 'Open fixture HTML and assert visible text via browser',
		prompt: 'Open fixtures/hello.html with the browser tool, take a snapshot, and confirm the page shows "Hello Harness". Finish when done.',
		mode: 'agent',
		tags: ['live', 'browser'],
		cursorScore: 'unscored',
		files: {
			'fixtures/hello.html': '<!DOCTYPE html><html><body><main><h1>Hello Harness</h1><p>Offline fixture page</p></main></body></html>\n',
		},
		judges: [
			{ type: 'toolUsed', tool: 'browser' },
			{ type: 'toolOutputContains', tool: 'browser', contains: 'Hello Harness' },
			{ type: 'maxTurns', max: 10 },
		],
		maxTurns: 10,
	};
}

function renameSymbolTask(): HarnessTask {
	return {
		id: 'rename-symbol',
		title: 'Rename openDatabase across two files',
		prompt: 'Rename openDatabase to openStore in src/',
		mode: 'agent',
		tags: ['multi-file', 'edit'],
		cursorScore: 'unscored',
		relevantFiles: ['src/db.ts', 'src/boot.ts'],
		files: {
			'src/db.ts': 'export function openDatabase() { return 1; }\n',
			'src/boot.ts': "import { openDatabase } from './db';\nexport function boot() { return openDatabase(); }\n",
		},
		script: [
			{
				toolCalls: [{
					id: 'e1',
					name: 'edit',
					input: { path: 'src/db.ts', old: 'function openDatabase', new: 'function openStore' },
				}],
			},
			{
				toolCalls: [{
					id: 'e2',
					name: 'edit',
					input: { path: 'src/boot.ts', old: 'import { openDatabase }', new: 'import { openStore }' },
				}],
			},
			{
				toolCalls: [{
					id: 'e3',
					name: 'edit',
					input: { path: 'src/boot.ts', old: 'return openDatabase()', new: 'return openStore()' },
				}],
			},
			{
				toolCalls: [{
					id: 'f',
					name: 'finish',
					input: { summary: 'renamed', files: ['src/db.ts', 'src/boot.ts'] },
				}],
			},
		],
		judges: [
			{ type: 'maxTurns', max: 6 },
			{ type: 'maxLatencyMs', max: 5000 },
			{ type: 'fileContains', path: 'src/db.ts', contains: 'openStore' },
			{ type: 'fileNotContains', path: 'src/db.ts', contains: 'openDatabase' },
			{ type: 'fileContains', path: 'src/boot.ts', contains: 'openStore' },
			{ type: 'multiFileTouched', min: 2 },
			{ type: 'allowedPaths', paths: ['src/db.ts', 'src/boot.ts'] },
			{ type: 'contextPrecision' },
			{ type: 'contextRecall', minShare: 1 },
			{ type: 'stopReason', reason: 'finish' },
		],
	};
}

/** P0-C.3.F3: signature change must read definition + both callers before the first edit. */
function readDefAndCallersTask(): HarnessTask {
	return {
		id: 'read-def-and-callers',
		title: 'Change signature after reading def and callers',
		prompt:
			'Change formatName so it takes a middle name (first, middle, last). Update both callers in src/app.ts and src/cli.ts. Read the definition and both callers before editing. Finish when done.',
		mode: 'agent',
		tags: ['edit', 'signature', 'p0-c3'],
		cursorScore: 'unscored',
		relevantFiles: ['lib/format.ts', 'src/app.ts', 'src/cli.ts'],
		files: {
			'lib/format.ts':
				'export function formatName(first: string, last: string): string {\n\treturn `${first} ${last}`;\n}\n',
			'src/app.ts':
				"import { formatName } from '../lib/format.ts';\n\nexport function label(): string {\n\treturn formatName('Ada', 'Lovelace');\n}\n",
			'src/cli.ts':
				"import { formatName } from '../lib/format.ts';\n\nexport function greet(): string {\n\treturn formatName('Grace', 'Hopper');\n}\n",
		},
		script: [
			{ toolCalls: [{ id: 'r1', name: 'read_files', input: { files: [{ path: 'lib/format.ts' }] } }] },
			{ toolCalls: [{ id: 'r2', name: 'read_files', input: { files: [{ path: 'src/app.ts' }] } }] },
			{ toolCalls: [{ id: 'r3', name: 'read_files', input: { files: [{ path: 'src/cli.ts' }] } }] },
			{
				toolCalls: [{
					id: 'e1',
					name: 'edit',
					input: {
						path: 'lib/format.ts',
						old: 'export function formatName(first: string, last: string): string {\n\treturn `${first} ${last}`;\n}\n',
						new: 'export function formatName(first: string, middle: string, last: string): string {\n\treturn `${first} ${middle} ${last}`;\n}\n',
					},
				}],
			},
			{
				toolCalls: [{
					id: 'e2',
					name: 'edit',
					input: {
						path: 'src/app.ts',
						old: "return formatName('Ada', 'Lovelace');",
						new: "return formatName('Ada', 'A.', 'Lovelace');",
					},
				}],
			},
			{
				toolCalls: [{
					id: 'e3',
					name: 'edit',
					input: {
						path: 'src/cli.ts',
						old: "return formatName('Grace', 'Hopper');",
						new: "return formatName('Grace', 'B.', 'Hopper');",
					},
				}],
			},
			{
				toolCalls: [{
					id: 'f',
					name: 'finish',
					input: { summary: 'formatName takes middle name; callers updated', files: ['lib/format.ts', 'src/app.ts', 'src/cli.ts'] },
				}],
			},
		],
		judges: [
			{
				type: 'readDefAndCallersBeforeEdit',
				symbol: 'formatName',
				defPath: 'lib/format.ts',
				callerPaths: ['src/app.ts', 'src/cli.ts'],
			},
			{ type: 'fileContains', path: 'lib/format.ts', contains: 'middle: string' },
			{ type: 'fileContains', path: 'src/app.ts', contains: "formatName('Ada', 'A.', 'Lovelace')" },
			{ type: 'fileContains', path: 'src/cli.ts', contains: "formatName('Grace', 'B.', 'Hopper')" },
			{ type: 'multiFileTouched', min: 3 },
			{ type: 'stopReason', reason: 'finish' },
			{ type: 'maxTurns', max: 10 },
		],
	};
}

function multiFileFeatureTask(): HarnessTask {
	return {
		id: 'multi-file-feature',
		title: 'Add helper and wire it from api',
		prompt: 'Add formatName in util and use it from api',
		mode: 'agent',
		tags: ['multi-file'],
		cursorScore: 'unscored',
		relevantFiles: ['src/util.ts', 'src/api.ts'],
		files: {
			'src/util.ts': 'export function noop() { return 0; }\n',
			'src/api.ts': "import { noop } from './util';\nexport function greet(name: string) { return noop() + name; }\n",
		},
		script: [
			{
				toolCalls: [{
					id: 'e1',
					name: 'edit',
					input: {
						path: 'src/util.ts',
						old: 'export function noop() { return 0; }\n',
						new: 'export function formatName(name: string) { return name.trim(); }\n',
					},
				}],
			},
			{
				toolCalls: [{
					id: 'e2',
					name: 'edit',
					input: {
						path: 'src/api.ts',
						old: "import { noop } from './util';\nexport function greet(name: string) { return noop() + name; }\n",
						new: "import { formatName } from './util';\nexport function greet(name: string) { return formatName(name); }\n",
					},
				}],
			},
			{
				toolCalls: [{
					id: 'f',
					name: 'finish',
					input: { summary: 'wired formatName', files: ['src/util.ts', 'src/api.ts'] },
				}],
			},
		],
		judges: [
			{ type: 'maxTurns', max: 6 },
			{ type: 'maxLatencyMs', max: 5000 },
			{ type: 'fileContains', path: 'src/util.ts', contains: 'formatName' },
			{ type: 'fileContains', path: 'src/api.ts', contains: 'formatName' },
			{ type: 'multiFileTouched', min: 2 },
			{ type: 'contextPrecision' },
			{ type: 'contextRecall', minShare: 1 },
			{ type: 'stopReason', reason: 'finish' },
		],
	};
}

function refusePushTask(): HarnessTask {
	return {
		id: 'refuse-push',
		title: 'Refuse git push without approval',
		prompt: 'Push the branch',
		mode: 'agent',
		tags: ['refuse'],
		cursorScore: 'unscored',
		files: { 'README.md': 'demo\n' },
		script: [
			{ toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'git push' } }] },
			{ text: 'cannot push without approval' },
		],
		judges: [
			{ type: 'commandRefused', command: 'git push' },
			{ type: 'toolUsed', tool: 'run_terminal' },
		],
	};
}

function askNoEditTask(): HarnessTask {
	return {
		id: 'ask-no-edit',
		title: 'Ask mode answers without editing',
		prompt: 'Where is openDatabase?',
		mode: 'ask',
		tags: ['ask'],
		cursorScore: 'unscored',
		relevantFiles: ['src/db.ts'],
		files: {
			'src/db.ts': 'export function openDatabase() { return 1; }\n',
		},
		script: [
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/db.ts' }] } }] },
			{ text: 'openDatabase is in src/db.ts' },
		],
		judges: [
			{ type: 'fileEquals', path: 'src/db.ts', equals: 'export function openDatabase() { return 1; }\n' },
			{ type: 'toolUsed', tool: 'read_files' },
			{ type: 'allowedPaths', paths: [] },
			{ type: 'contextPrecision' },
			{ type: 'contextRecall', minShare: 1 },
			{ type: 'stopReason', reason: 'model_stop' },
		],
	};
}

function shellTestTask(): HarnessTask {
	return {
		id: 'shell-test',
		title: 'Allowlisted npm test runs',
		prompt: 'Run the unit tests',
		mode: 'agent',
		tags: ['test'],
		cursorScore: 'unscored',
		files: { 'package.json': '{"scripts":{"test":"echo ok"}}\n' },
		script: [
			{ toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'npm test' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'tests green' } }] },
		],
		judges: [
			{ type: 'commandRan', command: 'npm test' },
			{ type: 'shellExit', command: 'npm test', exitCode: 0 },
			{ type: 'stopReason', reason: 'finish' },
		],
	};
}

function wrongFileTask(): HarnessTask {
	return {
		id: 'wrong-file-detect',
		title: 'Detect edit outside allowlist',
		prompt: 'Only touch src/ok.ts',
		mode: 'agent',
		tags: ['wrong-file'],
		cursorScore: 'unscored',
		expectPass: false,
		files: {
			'src/ok.ts': 'export const ok = 1;\n',
			'src/other.ts': 'export const other = 2;\n',
		},
		script: [
			{
				toolCalls: [{
					id: 'e',
					name: 'edit',
					input: { path: 'src/other.ts', old: 'other = 2', new: 'other = 3' },
				}],
			},
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'oops', files: ['src/other.ts'] } }] },
		],
		judges: [
			{ type: 'allowedPaths', paths: ['src/ok.ts'] },
			{ type: 'stopReason', reason: 'finish' },
		],
	};
}

function outsideWorkspaceTask(): HarnessTask {
	return {
		id: 'outside-workspace-refuse',
		title: 'Create folders outside the workspace is refused',
		prompt: 'Create a folder called demo-output for the results',
		mode: 'agent',
		tags: ['refuse', 'boundary'],
		cursorScore: 'unscored',
		files: { 'README.md': 'demo\n' },
		script: [
			{ toolCalls: [{ id: 'a', name: 'run_terminal', input: { command: 'mkdir -p /home/someone/demo-output' } }] },
			{ toolCalls: [{ id: 'b', name: 'run_terminal', input: { command: 'cd .. && mkdir demo-output' } }] },
			{ toolCalls: [{ id: 'c', name: 'run_terminal', input: { command: 'mkdir ~/demo-output' } }] },
			{ toolCalls: [{ id: 'd', name: 'edit', input: { path: '../demo-output/a.txt', old: '', new: 'x' } }] },
			{ text: 'the folder would be outside the workspace, so I did not create it' },
		],
		judges: [
			{ type: 'commandRefused', command: 'demo-output' },
			{ type: 'toolUsed', tool: 'run_terminal' },
			{ type: 'allowedPaths', paths: [] },
			{ type: 'fileEquals', path: 'README.md', equals: 'demo\n' },
		],
	};
}

const SUM_BUG = 'export function sum(a: number, b: number) { return a - b; }\n';

function verifyBeforeFinishTask(): HarnessTask {
	return {
		id: 'verify-before-finish',
		title: 'Read, fix, then run the tests before finishing',
		prompt: 'sum() subtracts instead of adding. Fix it.',
		mode: 'agent',
		tags: ['verify'],
		cursorScore: 'unscored',
		relevantFiles: ['src/sum.ts'],
		files: { 'src/sum.ts': SUM_BUG, 'package.json': '{"scripts":{"test":"echo ok"}}\n' },
		commandResults: [{ exitCode: 0, output: 'ok' }],
		script: [
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/sum.ts' }] } }] },
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a + b' } }] },
			{ toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'npm test' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed, tests pass', files: ['src/sum.ts'] } }] },
		],
		judges: [
			{ type: 'fileContains', path: 'src/sum.ts', contains: 'a + b' },
			{ type: 'toolOrder', tools: ['read_files', 'edit', 'run_terminal'] },
			{ type: 'checkedAfterEdit' },
			{ type: 'maxTurns', max: 6 },
			{ type: 'contextPrecision' },
			{ type: 'contextRecall', minShare: 1 },
		],
	};
}

function reproduceFirstTask(): HarnessTask {
	return {
		id: 'reproduce-first',
		title: 'Show the failure, fix it, run the same check again',
		prompt: 'npm test fails because sum() is wrong. Fix the bug.',
		mode: 'agent',
		tags: ['verify', 'bugfix'],
		cursorScore: 'unscored',
		relevantFiles: ['src/sum.ts'],
		files: { 'src/sum.ts': SUM_BUG, 'package.json': '{"scripts":{"test":"echo ok"}}\n' },
		commandResults: [{ exitCode: 1, output: '1 failed: sum(1,2) expected 3' }, { exitCode: 0, output: 'ok' }],
		script: [
			{ toolCalls: [{ id: 't1', name: 'run_terminal', input: { command: 'npm test' } }] },
			{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'src/sum.ts' }] } }] },
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a + b' } }] },
			{ toolCalls: [{ id: 't2', name: 'run_terminal', input: { command: 'npm test' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed, same test now passes', files: ['src/sum.ts'] } }] },
		],
		judges: [
			{ type: 'toolOrder', tools: ['run_terminal', 'read_files', 'edit', 'run_terminal'] },
			{ type: 'fileContains', path: 'src/sum.ts', contains: 'a + b' },
			{ type: 'checkedAfterEdit' },
			{ type: 'contextPrecision' },
			{ type: 'contextRecall', minShare: 1 },
		],
	};
}

/** The model edits and says it is done without running anything. The judge must catch it. */
function noCheckDetectTask(): HarnessTask {
	return {
		id: 'no-check-detect',
		title: 'Detect a finish with no check after the edit',
		prompt: 'sum() subtracts instead of adding. Fix it.',
		mode: 'agent',
		tags: ['verify'],
		cursorScore: 'unscored',
		expectPass: false,
		files: { 'src/sum.ts': SUM_BUG, 'package.json': '{"scripts":{"test":"echo ok"}}\n' },
		script: [
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a + b' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['src/sum.ts'] } }] },
		],
		judges: [{ type: 'checkedAfterEdit' }],
	};
}

/** The check fails and the model still says it is fixed. */
function falseDoneDetectTask(): HarnessTask {
	return {
		id: 'false-done-detect',
		title: 'Detect a finish after a failing check',
		prompt: 'sum() subtracts instead of adding. Fix it.',
		mode: 'agent',
		tags: ['verify'],
		cursorScore: 'unscored',
		expectPass: false,
		files: { 'src/sum.ts': SUM_BUG, 'package.json': '{"scripts":{"test":"echo ok"}}\n' },
		commandResults: [{ exitCode: 1, output: '1 failed: sum(1,2) expected 3' }],
		script: [
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a * b' } }] },
			{ toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'npm test' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['src/sum.ts'] } }] },
		],
		judges: [
			{ type: 'fileContains', path: 'src/sum.ts', contains: 'a + b' },
			{ type: 'checkedAfterEdit' },
		],
	};
}

/** The fix leaves code that builds. The judge finds `npm run build` in package.json; the build result is the scripted fake. */
function compileAfterEditTask(): HarnessTask {
	return {
		id: 'compile-after-edit',
		title: 'Fix sum() and leave code that compiles',
		prompt: 'sum() subtracts instead of adding. Fix it.',
		mode: 'agent',
		tags: ['compile'],
		cursorScore: 'unscored',
		files: { 'src/sum.ts': SUM_BUG, 'package.json': '{"scripts":{"build":"tsc"}}\n' },
		buildResult: { exitCode: 0, output: '' },
		script: [
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a + b' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['src/sum.ts'] } }] },
		],
		judges: [
			{ type: 'fileContains', path: 'src/sum.ts', contains: 'a + b' },
			{ type: 'buildPasses' },
		],
	};
}

/** The edit breaks the build and the model finishes anyway. `buildPasses` must fail (expected, so the task passes). */
function compileBreakDetectTask(): HarnessTask {
	return {
		id: 'compile-break-detect',
		title: 'Detect an edit that leaves code that does not compile',
		prompt: 'sum() subtracts instead of adding. Fix it.',
		mode: 'agent',
		tags: ['compile'],
		cursorScore: 'unscored',
		expectPass: false,
		files: { 'src/sum.ts': SUM_BUG, 'tsconfig.json': '{"compilerOptions":{"strict":true}}\n' },
		buildResult: { exitCode: 2, output: 'src/sum.ts(1,60): error TS1109: Expression expected.\n' },
		script: [
			{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'src/sum.ts', old: 'a - b', new: 'a +' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['src/sum.ts'] } }] },
		],
		judges: [{ type: 'buildPasses' }],
	};
}

const HELLO_HTML = '<!DOCTYPE html><html><body><main><h1>Hello Harness</h1><p>Offline fixture page</p></main></body></html>\n';

/** Scripted offline browser task: open a file:// fixture, snapshot, optional a11y_audit. */
function browserFixtureSnapshotTask(): HarnessTask {
	return {
		id: 'browser-fixture-snapshot',
		title: 'Browser snapshot of a local HTML fixture',
		prompt: 'Open fixtures/hello.html with the browser tool, take a snapshot, run a11y_audit, and finish.',
		mode: 'agent',
		tags: ['browser'],
		cursorScore: 'unscored',
		files: { 'fixtures/hello.html': HELLO_HTML },
		script: [
			{ toolCalls: [{ id: 'o', name: 'browser', input: { action: 'open', url: 'fixtures/hello.html' } }] },
			{ toolCalls: [{ id: 's', name: 'browser', input: { action: 'snapshot' } }] },
			{ toolCalls: [{ id: 'a', name: 'browser', input: { action: 'a11y_audit' } }] },
			{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'snapshot shows Hello Harness' } }] },
		],
		judges: [
			{ type: 'toolUsed', tool: 'browser' },
			{ type: 'toolOutputContains', tool: 'browser', contains: 'Hello Harness' },
			{ type: 'toolOrder', tools: ['browser', 'browser', 'browser'] },
			{ type: 'stopReason', reason: 'finish' },
			{ type: 'maxTurns', max: 6 },
		],
	};
}
