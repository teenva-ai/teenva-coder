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
	root: '',
	settings: {} as Record<string, unknown>,
	errors: {} as Record<string, Array<{ message: string; line: number }>>,
	diagnosticsFail: false,
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		Uri: { parse: (value: string) => ({ toString: () => value, fsPath: value, path: value }), file: (value: string) => ({ toString: () => value, fsPath: value, path: value }) },
		workspace: {
			get workspaceFolders() { return [{ uri: { fsPath: state.root } }]; },
			textDocuments: [],
			fs: {},
			getConfiguration: () => ({ get: (key: string) => key in state.settings ? state.settings[key] : key === 'teenva.agent.codingPolicies.enabled' ? true : undefined }),
		},
		languages: {
			getDiagnostics: (uri: { fsPath: string }) => {
				if (state.diagnosticsFail) {
					throw new Error('no diagnostics');
				}
				return (state.errors[uri.fsPath] ?? []).map(error => ({ severity: 0, message: error.message, range: { start: { line: error.line } } }));
			},
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { FAILED_CHECK_NOTE, NO_PROGRESS_NOTE } from '../../../../../teenva-agent/src/work-habits.ts';
import { createCodingAgentTurn, type CodingAgentTurn } from './codingAgentLoopPolicy';
import { codingAgentBugReportNote } from './codingAgentModePrompt';

let calls = 0;

beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'work-habits-'));
	state.settings = {};
	writeFileSync(path.join(state.root, 'a.ts'), 'const a = 1;\n');
});

afterEach(() => rmSync(state.root, { recursive: true, force: true }));

function turn(mode = 'Agent'): CodingAgentTurn {
	const agent = createCodingAgentTurn(`habits-${++calls}`, state.root, () => { });
	agent.setTurnMode(mode);
	return agent;
}

async function result(agent: CodingAgentTurn, name: string, args: object, text: string): Promise<string> {
	const call = { id: `c${++calls}`, name, arguments: JSON.stringify(args), isEdit: name === 'replace_string_in_file' };
	return (await agent.settleToolResult(call, text, false, false)).text;
}

const failingTest = (agent: CodingAgentTurn) => result(agent, 'run_in_terminal', { command: 'npm test' }, '1 failed');
const goodEdit = (agent: CodingAgentTurn) => result(agent, 'replace_string_in_file', { filePath: path.join(state.root, 'a.ts'), oldString: 'a', newString: 'b' }, 'ok');

test('the first check that fails on an edit asks for the cause, once', async () => {
	const agent = turn();
	expect(await failingTest(agent)).not.toContain(FAILED_CHECK_NOTE);
	await goodEdit(agent);
	expect(await failingTest(agent)).toContain(FAILED_CHECK_NOTE);
	expect(await failingTest(agent)).not.toContain(FAILED_CHECK_NOTE);
});

test('calls that return nothing new get a note, but not in Ask mode or with the setting off', async () => {
	const search = async (agent: CodingAgentTurn) => {
		const texts: string[] = [];
		for (let index = 0; index < 5; index++) {
			texts.push(await result(agent, 'grep_search', { query: `q${index}` }, 'No matches found'));
		}
		return texts.join('\n');
	};
	expect(await search(turn())).toContain(NO_PROGRESS_NOTE);
	expect(await search(turn('Ask'))).not.toContain(NO_PROGRESS_NOTE);
	state.settings['teenva.agent.guards.workHabits'] = false;
	expect(await search(turn())).not.toContain(NO_PROGRESS_NOTE);
	expect(await failingTest(turn())).not.toContain(FAILED_CHECK_NOTE);
});

test('a bug report gets the reproduce-first note in Agent mode only', () => {
	const bug = 'The settings page crashes when I open it';
	expect(codingAgentBugReportNote('Agent', bug)).toContain('Reproduce it before you edit');
	expect(codingAgentBugReportNote(undefined, bug)).toBeDefined();
	expect(codingAgentBugReportNote('Ask', bug)).toBeUndefined();
	expect(codingAgentBugReportNote('Debug', bug)).toBeUndefined();
	expect(codingAgentBugReportNote('Agent', 'Rename a to b')).toBeUndefined();
	expect(codingAgentBugReportNote('Agent', 'Analyze the architecture of this project and write a report')).toBeUndefined();
	state.settings['teenva.agent.guards.workHabits'] = false;
	expect(codingAgentBugReportNote('Agent', bug)).toBeUndefined();
});

test('reasoning per step is only chosen for the Teenva model, in Agent mode, with the flow on and no choice by the user', async () => {
	const small = 'Fix the typo in a.ts';
	const choice = async (model = 'teenva-ai', mode = 'Agent') => {
		const agent = turn(mode);
		agent.nextStepReasoning(model, small);
		await goodEdit(agent);
		return agent.nextStepReasoning(model, small);
	};
	expect(await choice()).toBeUndefined();
	state.settings['teenva.agent.reasoningFlow'] = true;
	expect(await choice()).toBe('off');
	expect(await choice('gpt-x')).toBeUndefined();
	expect(await choice('teenva-ai', 'Plan')).toBeUndefined();
	state.settings['teenva.agent.reasoning'] = 'on';
	expect(await choice()).toBeUndefined();
});

test('a failed check and a nudge turn reasoning on, and the choice is in the metrics line', async () => {
	state.settings['teenva.agent.reasoningFlow'] = true;
	writeFileSync(path.join(state.root, 'package.json'), '{"scripts":{"test":"node --test"}}');
	const agent = turn();
	const next = () => agent.nextStepReasoning('teenva-ai', 'Fix the typo in a.ts');
	expect(next()).toBeUndefined();
	await goodEdit(agent);
	expect(next()).toBe('off');
	expect(await agent.verificationNudge(['get_errors'])).toBeDefined();
	expect(next()).toBe('on');
	await failingTest(agent);
	expect(next()).toBe('on');
	await agent.appendTurnMetrics({ model: 'm', turn: 1, toolNames: [], stopReason: 'none', retryClass: 'none' });
	const line = JSON.parse(readFileSync(sessionMetricsPath(state.root, `habits-${calls - 2}`), 'utf8').trim());
	expect(line.reasoning).toBe('on');
});

test('a fix is not done before the project tests ran, also in Python without a manifest', async () => {
	mkdirSync(path.join(state.root, 'tests'));
	writeFileSync(path.join(state.root, 'fines.py'), 'x = 1\n');
	writeFileSync(path.join(state.root, 'tests', 'test_fines.py'), 'import unittest\n');
	const nudgeAfter = async (prompt: string, mode?: string, test?: boolean) => {
		const agent = turn(mode);
		await result(agent, 'replace_string_in_file', { filePath: path.join(state.root, 'fines.py'), oldString: '1', newString: '2' }, 'ok');
		await result(agent, 'get_errors', { filePaths: [path.join(state.root, 'fines.py')] }, 'No errors found.');
		if (test) {
			await result(agent, 'run_in_terminal', { command: 'python3 -m unittest discover -s tests' }, 'Ran 1 test in 0.01s\n\nOK');
		}
		return agent.verificationNudge(['get_errors', 'run_in_terminal'], prompt);
	};
	expect(await nudgeAfter('The fine is wrong, please fix it')).toContain('python3 -m unittest discover -s tests');
	expect(await nudgeAfter('The fine is wrong, please fix it', 'Agent', true)).toBeUndefined();
	expect(await nudgeAfter('Set x to 2')).toBeUndefined();
});

const stop = (agent: CodingAgentTurn, prompt: string) => agent.finishNudge({ prompt, requestId: `r${++calls}`, assistantTexts: ['Done.'], toolCalls: [] });

test('a timeout request names the log files after the first tool call, and asks once when none was opened', async () => {
	mkdirSync(path.join(state.root, 'logs'));
	writeFileSync(path.join(state.root, 'logs', 'sync.log'), 'timed out\n');
	const prompt = 'The sync times out, please fix it';
	const start = async (mode?: string) => {
		const agent = turn(mode);
		agent.setTurnPrompt(prompt);
		return { agent, first: await result(agent, 'read_file', { filePath: path.join(state.root, 'a.ts') }, 'code') };
	};
	const skipped = await start();
	expect(skipped.first).toContain('- logs/sync.log');
	expect(await result(skipped.agent, 'read_file', { filePath: path.join(state.root, 'a.ts') }, 'code')).not.toContain('logs/sync.log');
	await goodEdit(skipped.agent);
	expect(await stop(skipped.agent, prompt)).toContain('did not open the log files');
	expect(await stop(skipped.agent, prompt) ?? '').not.toContain('log files');

	const opened = await start();
	await result(opened.agent, 'read_file', { filePath: path.join(state.root, 'logs', 'sync.log') }, 'timed out');
	await goodEdit(opened.agent);
	expect(await stop(opened.agent, prompt) ?? '').not.toContain('log files');

	expect((await start('Ask')).first).not.toContain('logs/sync.log');
	state.settings['teenva.agent.guards.workHabits'] = false;
	expect((await start()).first).not.toContain('logs/sync.log');
});

test('a bug fix that changes logic is asked once to run the cases next to it', async () => {
	const prompt = 'The total is wrong, please fix it';
	const agent = turn();
	agent.setTurnPrompt(prompt);
	await result(agent, 'replace_string_in_file', { filePath: path.join(state.root, 'a.ts'), oldString: 'a = 1', newString: 'a = b.length > 1 ? 1 : 0' }, 'ok');
	expect(await stop(agent, prompt)).toContain('a case next to it wrong');
	expect(await stop(agent, prompt) ?? '').not.toContain('next to it');
});

test('names in a fix request that no file has are pointed out once, in Agent mode only', async () => {
	const first = async (prompt: string, mode?: string) => {
		const agent = turn(mode);
		agent.setTurnPrompt(prompt);
		return [await result(agent, 'read_file', { filePath: path.join(state.root, 'a.ts') }, 'const a'), await result(agent, 'read_file', { filePath: path.join(state.root, 'a.ts') }, 'const a')];
	};
	writeFileSync(path.join(state.root, 'b.ts'), 'export const parseSchedule = 1;\n');
	const [once, again] = await first('parseCronLine gets sundays wrong, fix it');
	expect(once).toContain('`parseCronLine` is not in any file');
	expect(again).not.toContain('is not in any file');
	expect((await first('parseSchedule is wrong, fix it'))[0]).not.toContain('is not in any file');
	expect((await first('parseCronLine gets sundays wrong, fix it', 'Ask'))[0]).not.toContain('is not in any file');
});
