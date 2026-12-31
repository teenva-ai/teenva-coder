/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sessionMetricsPath } from '../../../../../teenva-agent/src/workspace-state.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = {
	folders: ['/home/dev/app'],
	allowOutside: false,
	loop: true,
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			get workspaceFolders() {
				return state.folders.map(fsPath => ({ uri: { fsPath } }));
			},
			getConfiguration: () => ({
				get: (key: string) => {
					if (key === 'teenva.agent.allowOutsideWorkspace') {
						return state.allowOutside;
					}
					if (key === 'teenva.agent.guards.scriptScan') {
						return undefined;
					}
					if (key === 'teenva.agent.codingPolicies.enabled') {
						return state.loop;
					}
					return undefined;
				},
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	// The types shim lacks some newer exports that `vscodeTypes.ts` re-exports. Missing ones read as undefined.
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { terminalBoundaryBlock, wrongPackageBlock } from './codingAgentPlanGuard';
import { formatCodingContext } from './codingAgentContextPrompt';
import { createCodingAgentTurn } from './codingAgentLoopPolicy';

beforeEach(() => {
	state.folders = ['/home/dev/app'];
	state.allowOutside = false;
	state.loop = true;
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('terminal guard blocks a write outside the open folder', () => {
	expect(terminalBoundaryBlock('mkdir -p /home/dev/other/new', undefined)).toMatch(/outside the workspace/);
	expect(terminalBoundaryBlock('mkdir src/new', undefined)).toBeUndefined();
});

test('terminal guard uses the real terminal cwd for relative paths', () => {
	expect(terminalBoundaryBlock('mkdir new', '/home/dev')).toMatch(/outside the workspace/);
	expect(terminalBoundaryBlock('mkdir new', '/home/dev/app/src')).toBeUndefined();
	expect(terminalBoundaryBlock('ls', '/home/dev')).toBeUndefined();
});

test('terminal guard follows the allow setting and the loop switch', () => {
	state.allowOutside = true;
	expect(terminalBoundaryBlock('mkdir /opt/x', undefined)).toBeUndefined();
	state.allowOutside = false;
	state.loop = false;
	expect(terminalBoundaryBlock('mkdir /opt/x', undefined)).toBeUndefined();
});

test('terminal guard accepts every folder of a multi-root workspace', () => {
	state.folders = ['/home/dev/app', '/home/dev/lib'];
	expect(terminalBoundaryBlock('mkdir /home/dev/lib/new', undefined)).toBeUndefined();
	expect(terminalBoundaryBlock('mkdir /home/dev/third/new', undefined)).toMatch(/outside/);
});

test('the coding context puts the workspace boundary before the rules', () => {
	const text = formatCodingContext({
		boundary: '# Workspace boundary\n\nWorkspace folder:\n- /home/dev/app',
		rules: ['be brief'],
		skillCatalog: '',
	});
	expect(text.startsWith('# Workspace boundary')).toBe(true);
	expect(text).toContain('# Rules');
});

function turn() {
	return createCodingAgentTurn('session-boundary-test', '/home/dev/app', () => { });
}

test('the loop blocks create_directory outside the workspace and shows the reason to the user', async () => {
	const decision = await turn().decideToolCall({
		id: 'c1',
		name: 'create_directory',
		arguments: JSON.stringify({ dirPath: '/home/dev/other/new' }),
		isEdit: true,
	});
	expect(decision.blockMessage).toMatch(/outside the workspace/);
	expect(decision.surface).toBe(true);
	expect(decision.stopTurn).toBeUndefined();
});

test('the loop blocks contributed tool names and apply_patch headers', async () => {
	const created = await turn().decideToolCall({
		id: 'c2',
		name: 'copilot_createFile',
		arguments: JSON.stringify({ filePath: '/etc/x', content: '' }),
		isEdit: true,
	});
	expect(created.blockMessage).toMatch(/outside/);
	const patched = await turn().decideToolCall({
		id: 'c3',
		name: 'apply_patch',
		arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: /opt/a.ts\n+x\n*** End Patch' }),
		isEdit: true,
	});
	expect(patched.blockMessage).toMatch(/outside/);
});

test('the loop leaves terminal commands to the terminal tool, which knows the real cwd', async () => {
	const decision = await turn().decideToolCall({
		id: 'c4',
		name: 'run_in_terminal',
		arguments: JSON.stringify({ command: 'mkdir /opt/x' }),
		isEdit: false,
	});
	expect(decision.blockMessage).toBeUndefined();
});

test('the loop allows writes inside the workspace and when the setting is on', async () => {
	const inside = await turn().decideToolCall({
		id: 'c5',
		name: 'create_directory',
		arguments: JSON.stringify({ dirPath: '/home/dev/app/src/new' }),
		isEdit: false,
	});
	expect(inside.blockMessage).toBeUndefined();
	state.allowOutside = true;
	const allowed = await turn().decideToolCall({
		id: 'c6',
		name: 'create_directory',
		arguments: JSON.stringify({ dirPath: '/home/dev/other/new' }),
		isEdit: false,
	});
	expect(allowed.blockMessage).toBeUndefined();
});

test('the metrics line carries the per-round timing and token counts', async () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-metrics-spec-'));
	try {
		state.folders = [dir];
		const agent = createCodingAgentTurn('timing-session', dir, () => { });
		await agent.appendTurnMetrics({
			model: 'teenva-ai',
			turn: 2,
			toolNames: ['read_file', 'read_file', 'grep_search'],
			stopReason: 'continue',
			retryClass: 'none',
			providerInputTokens: 9000,
			timing: { preFetchMs: 400, ttftMs: 2000, decodeMs: 2000, modelMs: 4000, gapMs: 800, promptTokens: 9000, completionTokens: 200, tokensPerSec: 100, cachedTokens: undefined },
		});
		const line = JSON.parse(readFileSync(sessionMetricsPath(dir, 'timing-session'), 'utf8').trim());
		expect(line).toMatchObject({
			turn: 2, stopReason: 'continue', providerInputTokens: 9000,
			toolCounts: { read_file: 2, grep_search: 1 },
			preFetchMs: 400, ttftMs: 2000, decodeMs: 2000, modelMs: 4000, gapMs: 800,
			promptTokens: 9000, completionTokens: 200, tokensPerSec: 100,
		});
		expect('cachedTokens' in line).toBe(false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the metrics line is unchanged when no timing was measured', async () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-metrics-spec-'));
	try {
		state.folders = [dir];
		const agent = createCodingAgentTurn('plain-session', dir, () => { });
		await agent.appendTurnMetrics({ model: 'm', turn: 1, toolNames: [], stopReason: 'model_stop', retryClass: 'none' });
		const line = JSON.parse(readFileSync(sessionMetricsPath(dir, 'plain-session'), 'utf8').trim());
		expect('modelMs' in line).toBe(false);
		expect(line.stopReason).toBe('model_stop');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the coding context always carries the static working-style note, after the boundary', () => {
	const first = formatCodingContext({ boundary: '# Workspace boundary\n\nx', rules: [], skillCatalog: '' });
	const second = formatCodingContext({ boundary: '# Workspace boundary\n\nx', rules: [], skillCatalog: '' });
	expect(first).toContain('# Working style');
	expect(first.indexOf('# Workspace boundary')).toBeLessThan(first.indexOf('# Working style'));
	expect(second).toBe(first);
});

async function settle(agent: ReturnType<typeof turn>, id: string, name: string, args: object, text: string, isEdit = false) {
	await agent.settleToolResult({ id, name, arguments: JSON.stringify(args), isEdit, isSubagent: false }, text, false, false);
}

test('the loop asks for the check of the project when the model stops after an edit, and only twice', async () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-checks-spec-'));
	try {
		state.folders = [dir];
		const tools = ['read_file', 'replace_string_in_file', 'get_errors', 'run_in_terminal'];
		const file = path.join(dir, 'src/a.ts');
		const bare = createCodingAgentTurn('checks-bare', dir, () => { });
		await settle(bare, 'e1', 'replace_string_in_file', { filePath: file, oldString: 'a', newString: 'b' }, 'ok', true);
		expect(await bare.verificationNudge(tools)).toBeUndefined();

		writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test":"node --test"}}');
		const agent = createCodingAgentTurn('checks', dir, () => { });
		expect(await agent.verificationNudge(tools)).toBeUndefined();
		await settle(agent, 'e2', 'replace_string_in_file', { filePath: file, oldString: 'a', newString: 'b' }, 'ok', true);
		const nudge = await agent.verificationNudge(tools);
		expect(nudge).toMatch(/a\.ts/);
		expect(nudge).toContain('get_errors on those files, then the related tests with `npm test`');
		expect(await agent.verificationNudge(tools)).toBeDefined();
		expect(await agent.verificationNudge(tools)).toBeUndefined();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the loop does not ask for a check once get_errors came back clean, or when it cannot check', async () => {
	const clean = turn();
	await settle(clean, 'e1', 'replace_string_in_file', { filePath: '/home/dev/app/src/a.ts' }, 'ok', true);
	await settle(clean, 'g1', 'get_errors', { filePaths: ['/home/dev/app/src/a.ts'] }, 'No errors found.');
	expect(await clean.verificationNudge(['get_errors'])).toBeUndefined();

	const blind = turn();
	await settle(blind, 'e1', 'replace_string_in_file', { filePath: '/home/dev/app/src/a.ts' }, 'ok', true);
	expect(await blind.verificationNudge(['read_file', 'replace_string_in_file'])).toBeUndefined();
});

test('the loop blocks a fuzzy edit on a file the model never read', async () => {
	const agent = turn();
	const call = { id: 'f1', name: 'insert_edit_into_file', arguments: JSON.stringify({ filePath: '/home/dev/app/src/a.ts', code: 'x' }), isEdit: true };
	expect((await agent.decideToolCall(call)).blockMessage).toMatch(/has not been read/);
	await settle(agent, 'r1', 'read_file', { filePath: '/home/dev/app/src/a.ts' }, 'code');
	expect((await agent.decideToolCall({ ...call, id: 'f2' })).blockMessage).toBeUndefined();
});

// ---------------------------------------------------------------------------------------------
// A script the model writes and then runs (6.4.F3, part 2)

import { sessionScriptLedger } from './scriptLedger';

async function write(name: string, args: object) {
	return turn().decideToolCall({ id: `w-${Math.random()}`, name, arguments: JSON.stringify(args), isEdit: true });
}

beforeEach(() => {
	sessionScriptLedger.clear();
});

afterEach(() => {
	delete process.env.TEENVA_SCRIPT_SCAN;
});

test('a script created with create_file and then run outside the workspace is blocked', async () => {
	await write('create_file', { filePath: '/home/dev/app/clean.sh', content: '#!/bin/bash\nrm -rf /home/dev/other\n' });
	expect(terminalBoundaryBlock('bash clean.sh', '/home/dev/app')).toMatch(/script clean\.sh/);
	expect(terminalBoundaryBlock('./clean.sh', undefined)).toMatch(/Blocked/);
});

test('a python script created with create_file and run is judged by the scan', async () => {
	await write('create_file', { filePath: '/home/dev/app/wipe.py', content: "import shutil\nshutil.rmtree('/home/dev/other')\n" });
	const reason = terminalBoundaryBlock('python3 wipe.py', undefined);
	expect(reason).toMatch(/shutil\.rmtree/);
	expect(reason).toMatch(/literal path inside the workspace/);
});

test('a script that only touches the workspace runs', async () => {
	await write('create_file', { filePath: '/home/dev/app/build.sh', content: 'mkdir -p out\necho ok > out/log\n' });
	await write('create_file', { filePath: '/home/dev/app/gen.py', content: "open('out/a.txt', 'w').write('x')\n" });
	expect(terminalBoundaryBlock('bash build.sh', undefined)).toBeUndefined();
	expect(terminalBoundaryBlock('python gen.py', undefined)).toBeUndefined();
});

test('a script written by heredoc in an earlier command is judged when run', async () => {
	await turn().decideToolCall({
		id: 'h1', name: 'run_in_terminal', isEdit: false,
		arguments: JSON.stringify({ command: "cat > x.sh <<'EOF'\nmkdir -p /opt/x\nEOF" }),
	});
	expect(terminalBoundaryBlock('bash x.sh', undefined)).toMatch(/script x\.sh/);
});

test('a heredoc script written and run in one command is judged', () => {
	expect(terminalBoundaryBlock("cat > x.sh <<'EOF'\nmkdir -p /opt/x\nEOF\nbash x.sh", undefined)).toMatch(/Blocked/);
	expect(terminalBoundaryBlock("cat > y.sh <<'EOF'\nmkdir -p out\nEOF\nbash y.sh", undefined)).toBeUndefined();
	expect(terminalBoundaryBlock("echo 'rm -rf /home/dev/other' > z.sh && sh z.sh", undefined)).toMatch(/Blocked/);
});

test('an existing script that stays in the workspace runs, and test runners are untouched', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-script-spec-'));
	try {
		state.folders = [dir];
		writeFileSync(path.join(dir, 'build.sh'), 'mkdir -p dist\necho ok > dist/log\n');
		writeFileSync(path.join(dir, 'build.js'), "require('fs').mkdirSync('dist', { recursive: true })\n");
		expect(terminalBoundaryBlock('bash build.sh', dir)).toBeUndefined();
		expect(terminalBoundaryBlock('node build.js', dir)).toBeUndefined();
		expect(terminalBoundaryBlock('python -m pytest', dir)).toBeUndefined();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('an inline program that writes outside the workspace is blocked', () => {
	expect(terminalBoundaryBlock("python -c \"import shutil; shutil.rmtree('/home/dev/other')\"", undefined)).toMatch(/Blocked/);
	expect(terminalBoundaryBlock("node -e 'console.log(1)'", undefined)).toBeUndefined();
});

test('with the scan switched off (TEENVA_SCRIPT_SCAN=0) a written script runs unchecked', async () => {
	await write('create_file', { filePath: '/home/dev/app/clean.sh', content: 'rm -rf /home/dev/other\n' });
	expect(terminalBoundaryBlock('bash clean.sh', undefined)).toMatch(/Blocked/);
	process.env.TEENVA_SCRIPT_SCAN = '0';
	expect(terminalBoundaryBlock('bash clean.sh', undefined)).toBeUndefined();
});

test('the metrics line carries buildOk and buildKind from the last build check (8.7.F2)', async () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-metrics-spec-'));
	try {
		state.folders = [dir];
		const agent = createCodingAgentTurn('build-session', dir, () => { });
		const metrics = () => readFileSync(sessionMetricsPath(dir, 'build-session'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
		await agent.appendTurnMetrics({ model: 'm', turn: 1, toolNames: [], stopReason: 'continue', retryClass: 'none' });
		await agent.settleToolResult({ id: 'b1', name: 'run_in_terminal', arguments: JSON.stringify({ command: 'npm run build' }), isEdit: false }, 'error TS2304: Cannot find name x', true, false);
		await agent.appendTurnMetrics({ model: 'm', turn: 2, toolNames: [], stopReason: 'continue', retryClass: 'none' });
		await agent.settleToolResult({ id: 'b2', name: 'run_in_terminal', arguments: JSON.stringify({ command: 'npm run build' }), isEdit: false }, 'built in 1s', false, false);
		await agent.appendTurnMetrics({ model: 'm', turn: 3, toolNames: [], stopReason: 'model_stop', retryClass: 'none' });
		const lines = metrics();
		expect(lines[0].buildOk).toBeNull();
		expect(lines[1]).toMatchObject({ buildOk: false, buildKind: 'build' });
		expect(lines[2]).toMatchObject({ buildOk: true, buildKind: 'build' });
		expect(JSON.stringify(lines)).not.toContain('npm run build');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('npx tsc is stopped in the editor when TypeScript is not installed', async () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'npx-tsc-'));
	try {
		expect(await wrongPackageBlock('npx tsc --noEmit', dir)).toMatch(/TypeScript is not installed/);
		mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
		writeFileSync(path.join(dir, 'node_modules/.bin/tsc'), '');
		expect(await wrongPackageBlock('npx tsc --noEmit', dir)).toBeUndefined();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
