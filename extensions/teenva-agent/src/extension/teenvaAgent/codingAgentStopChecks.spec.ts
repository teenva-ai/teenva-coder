/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Raw } from '@vscode/prompt-tsx';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CancellationToken } from 'vscode';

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

import { ChatFetchResponseType, ChatLocation } from '../../platform/chat/common/commonTypes';
import { CustomDataPartMimeTypes } from '../../platform/endpoint/common/endpointTypes';
import type { IChatEndpoint } from '../../platform/networking/common/networking';
import { resetFinishGateLedger } from './codingAgentFinishGate';
import { createCodingAgentTurn, type AgentStopFacts, type CodingAgentTurn } from './codingAgentLoopPolicy';
import { beginLessonTurn, rememberIncomingLessons } from '../../../../../teenva-agent/src/lesson-guard.ts';

let file: string;
let calls = 0;

beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'stop-checks-'));
	state.settings = {};
	state.errors = {};
	state.diagnosticsFail = false;
	file = path.join(state.root, 'a.ts');
	writeFileSync(file, 'const a = 1;\n');
	resetFinishGateLedger();
});

afterEach(() => rmSync(state.root, { recursive: true, force: true }));

function turn(mode = 'Agent'): CodingAgentTurn {
	const agent = createCodingAgentTurn(`stop-${++calls}`, state.root, () => { });
	agent.setTurnMode(mode);
	return agent;
}

async function run(agent: CodingAgentTurn, name: string, args: object, act: () => void = () => { }): Promise<void> {
	const call = { id: `c${++calls}`, name, arguments: JSON.stringify(args), isEdit: name !== 'read_file', isRead: name === 'read_file' };
	const decision = await agent.decideToolCall(call);
	expect(decision.blockMessage).toBeUndefined();
	act();
	await agent.settleToolResult(call, 'ok', false, false);
}

async function edit(agent: CodingAgentTurn, errorsAfter: Array<{ message: string; line: number }> = [], text = `const a = ${++calls};\n`): Promise<void> {
	await run(agent, 'read_file', { filePath: file });
	await run(agent, 'replace_string_in_file', { filePath: file, oldString: 'const a', newString: 'const a' }, () => {
		writeFileSync(file, text);
		state.errors[file] = errorsAfter;
	});
}

function facts(extra: Partial<AgentStopFacts> = {}): AgentStopFacts {
	return { prompt: 'Change a', requestId: `r${calls}`, assistantTexts: ['Changed a.'], toolCalls: [], ...extra };
}

const todoCall = (status: string) => ({ name: 'manage_todo_list', arguments: JSON.stringify({ todoList: [{ id: 1, title: 'update the callers', status }] }) });

test('a new error is reported once with its place, and an unchanged one is not asked about again', async () => {
	const agent = turn();
	await edit(agent, [{ message: 'Cannot find name b', line: 4 }]);
	const nudge = await agent.finishNudge(facts());
	expect(nudge).toMatch(/^Before you finish: /);
	expect(nudge).toContain('- a.ts:5: Cannot find name b');
	expect(nudge).not.toContain('task_complete');
	expect(await agent.finishNudge(facts())).toBeUndefined();
});

test('an error that was there before the edit is not reported, even when it moved', async () => {
	state.errors[file] = [{ message: 'Old problem', line: 1 }];
	const agent = turn();
	await edit(agent, [{ message: 'Old problem', line: 9 }]);
	expect(await agent.finishNudge(facts())).toBeUndefined();
});

test('a second copy of an old error counts as new', async () => {
	state.errors[file] = [{ message: 'Old problem', line: 1 }];
	const agent = turn();
	await edit(agent, [{ message: 'Old problem', line: 1 }, { message: 'Old problem', line: 7 }]);
	expect(await agent.finishNudge(facts())).toContain('a.ts:8: Old problem');
});

test('open todos of this turn are asked about once', async () => {
	const agent = turn();
	await edit(agent);
	const nudge = await agent.finishNudge(facts({ toolCalls: [todoCall('not-started')], requestId: 'todo' }));
	expect(nudge).toMatch(/^Before you finish: 1 todo is still open/);
	expect(nudge).toContain('update the callers');
	expect(await agent.finishNudge(facts({ toolCalls: [todoCall('not-started')], requestId: 'todo' }))).toBeUndefined();
});

test('a small edit with nothing left over ends without an extra step', async () => {
	const agent = turn();
	await edit(agent);
	expect(await agent.finishNudge(facts({ prompt: 'Fix the typo in a.ts', toolCalls: [todoCall('completed')] }))).toBeUndefined();
});

const bigFunction = (name: string, branches: number) => `export function ${name}(x: number): number {\n${Array.from({ length: branches }, (_, i) => `\tif (x === ${i}) {\n\t\treturn ${i};\n\t}`).join('\n')}\n\treturn -1;\n}\n`;

test.each([
	['one more branch in a function that was too long already', bigFunction('old', 60), bigFunction('old', 61), undefined],
	['a change next to such a function', bigFunction('old', 60), `${bigFunction('old', 60)}export const b = 1;\n`, undefined],
	['a new function that is far over the limit', 'export const a = 1;\n', `export const a = 1;\n${bigFunction('fresh', 60)}`, 'fresh'],
])('code quality: %s', async (_name, before, after, expected) => {
	writeFileSync(file, before);
	const agent = turn();
	await edit(agent, [], after);
	const nudge = await agent.finishNudge(facts({ prompt: 'Add a case to a.ts' }));
	if (expected === undefined) {
		expect(nudge).toBeUndefined();
	} else {
		expect(nudge).toContain(expected);
		expect(nudge).toContain('Your change made these worse');
	}
});

test('a turn that changed no files is left alone', async () => {
	const agent = turn();
	await run(agent, 'read_file', { filePath: file });
	state.errors[file] = [{ message: 'Cannot find name b', line: 0 }];
	expect(await agent.finishNudge(facts({ toolCalls: [todoCall('not-started')] }))).toBeUndefined();
});

test('at most two nudges per turn, also when every fix brings a new error', async () => {
	const agent = turn();
	for (const [round, message] of ['first', 'second', 'third'].entries()) {
		await edit(agent, [{ message, line: 0 }]);
		const nudge = await agent.finishNudge(facts());
		if (round < 2) {
			expect(nudge).toContain(message);
		} else {
			expect(nudge).toBeUndefined();
		}
	}
});

test('a deleted file, the setting and a failing check never hold the turn back', async () => {
	const gone = turn();
	await edit(gone, [{ message: 'Broken', line: 0 }]);
	rmSync(file);
	expect(await gone.finishNudge(facts())).toBeUndefined();
	gone.release();

	writeFileSync(file, 'const a = 1;\n');
	state.errors = {};
	const off = turn();
	await edit(off, [{ message: 'Broken', line: 0 }]);
	state.settings['teenva.agent.guards.agentStopChecks'] = false;
	expect(await off.finishNudge(facts())).toBeUndefined();

	state.settings = {};
	state.diagnosticsFail = true;
	expect(await off.finishNudge(facts())).toBeUndefined();
});

test('the size estimate counts the reasoning that is sent back', async () => {
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) } as unknown as CancellationToken;
	let summaries = 0;
	const endpoint = (model: string) => ({ model, makeChatRequest2: async () => { summaries++; return { type: ChatFetchResponseType.Success, value: 'Summary.' }; } }) as unknown as IChatEndpoint;
	const text = (value: string): Raw.ChatCompletionContentPart => ({ type: Raw.ChatCompletionContentPartKind.Text, text: value });
	const thinking = { type: Raw.ChatCompletionContentPartKind.Opaque, value: { type: CustomDataPartMimeTypes.ThinkingData, thinking: { id: 't', text: 'think '.repeat(100_000) } } } as Raw.ChatCompletionContentPart;
	const messages: Raw.ChatMessage[] = [
		{ role: Raw.ChatRole.User, content: [text('Fix it.')] },
		...Array.from({ length: 4 }, (): Raw.ChatMessage => ({ role: Raw.ChatRole.Assistant, content: [thinking, text('x '.repeat(8_000))] })),
		{ role: Raw.ChatRole.User, content: [text('Go on.')] },
	];
	expect(await turn().compactIfNeeded(messages, endpoint('gpt-x'), ChatLocation.Agent, token)).toBeUndefined();
	expect(await turn().compactIfNeeded(messages, endpoint('teenva-ai'), ChatLocation.Agent, token)).toBeDefined();
	expect(summaries).toBe(1);
});

/** The review is on without a setting. */
const REVIEW_ON = {};

/** Changes `count` files through the agent, the first of them new. */
async function editMany(agent: CodingAgentTurn, count: number): Promise<void> {
	for (let i = 0; i < count; i++) {
		const target = path.join(state.root, `m${i}.ts`);
		if (i > 0) {
			writeFileSync(target, `export const before${i} = ${i};\n`);
			await run(agent, 'read_file', { filePath: target });
		}
		await run(agent, i > 0 ? 'replace_string_in_file' : 'create_file', { filePath: target, content: 'x', oldString: 'before', newString: 'after' }, () => writeFileSync(target, `export const after${i} = ${i};\n`));
	}
}

test('the lesson review is asked with an empty tool list, and a missing verdict does not keep the turn open', async () => {
	beginLessonTurn();
	rememberIncomingLessons([{ id: 'h', rule: 'When a request says a field name stays as it is, keep that name as the only name for the value.' }]);
	const agent = turn();
	await edit(agent);
	const seen: Array<string[] | undefined> = [];
	const askReviewer: AgentStopFacts['askReviewer'] = async (_system, _prompt, tools) => {
		seen.push(tools.definitions.map(tool => tool.name));
		return '';
	};
	expect(await agent.finishNudge(facts({ requestId: 'lesson-review', askReviewer, prompt: 'rename the account fields' })) ?? '').not.toMatch(/Lesson ignored/);
	expect(seen).toEqual([[]]);
	beginLessonTurn();
	rememberIncomingLessons([]);
});

test('a change of more than 3 files is reviewed once from the real diff, and the findings go back once', async () => {
	state.settings = REVIEW_ON;
	const agent = turn();
	await editMany(agent, 4);
	const asked: string[] = [];
	const askReviewer = async (_system: string, prompt: string) => {
		asked.push(prompt);
		return '[high] m1.ts:1 The callers still use before1. Fix: rename them.';
	};
	const nudge = await agent.finishNudge(facts({ requestId: 'review', askReviewer }));
	expect(nudge).toMatch(/^Before you finish: a separate review of your 4 changed files/);
	expect(nudge).toContain('m1.ts:1 The callers still use before1');
	expect(asked[0]).toContain('-export const before1 = 1;');
	expect(asked[0]).toContain('+export const after1 = 1;');
	expect(asked[0]).toContain('--- /dev/null');
	expect(asked[0]).toContain('Change a');
	const second = await agent.finishNudge(facts({ requestId: 'review', askReviewer }));
	expect(second ?? '').not.toMatch(/review/);
	expect(asked).toHaveLength(1);
});

test('the reviewer can open and search the workspace, but not private, ignored or outside files', async () => {
	state.settings = REVIEW_ON;
	const outside = mkdtempSync(path.join(tmpdir(), 'review-outside-'));
	writeFileSync(path.join(outside, 'far.ts'), 'after1 far away\n');
	symlinkSync(path.join(outside, 'far.ts'), path.join(state.root, 'link.ts'));
	writeFileSync(path.join(state.root, 'user.ts'), 'before1();\n');
	writeFileSync(path.join(state.root, '.env'), 'before1=hidden-value\n');
	writeFileSync(path.join(state.root, 'ignored.ts'), 'before1 // ignored-value\n');
	const agent = turn();
	await editMany(agent, 4);
	const seen: Record<string, string> = {};
	const askReviewer: AgentStopFacts['askReviewer'] = async (_system, _prompt, tools) => {
		expect(tools.definitions.map(tool => tool.name)).toEqual(['read_file', 'search']);
		for (const file of ['user.ts', '.env', 'ignored.ts', 'link.ts', path.join(outside, 'far.ts'), 'm1.ts']) {
			seen[path.basename(file)] = await tools.run('read_file', JSON.stringify({ path: file }));
		}
		seen.search = await tools.run('search', '{"query":"before1"}');
		seen.searchEnv = await tools.run('search', '{"query":"before1","path":".env"}');
		seen.edit = await tools.run('edit', '{"path":"user.ts","content":"x"}');
		seen.bad = await tools.run('read_file', '{"path":');
		return 'No findings.';
	};
	await agent.finishNudge(facts({ requestId: 'tools', askReviewer, isIgnored: async file => path.basename(file) === 'ignored.ts' }));
	expect(seen['user.ts']).toContain('1|before1();');
	expect(seen['m1.ts']).toContain('after1');
	for (const hidden of ['.env', 'ignored.ts', 'link.ts', 'far.ts']) {
		expect(seen[hidden]).toContain('outside the workspace');
		expect(seen[hidden]).not.toMatch(/value|far away/);
	}
	expect(seen.search).toContain('user.ts:1: before1();');
	expect(`${seen.search}${seen.searchEnv}`).not.toMatch(/hidden-value|ignored-value/);
	expect(seen.edit).toContain('Unknown tool');
	expect(seen.bad).toContain('not valid JSON');
	expect(readFileSync(path.join(state.root, 'user.ts'), 'utf8')).toBe('before1();\n');
});

test('a clean independent review adds no second review', async () => {
	state.settings = REVIEW_ON;
	const agent = turn();
	await editMany(agent, 4);
	expect(await agent.finishNudge(facts({ requestId: 'clean', askReviewer: async () => 'No findings.' })) ?? '').not.toMatch(/review/);
});

test.each([
	['gives no answer', async () => undefined],
	['gives an unusable answer', async () => 'Looks interesting.'],
	['fails', async () => { throw new Error('offline'); }],
])('when the reviewer %s, the agent reviews its own work as before', async (name, askReviewer) => {
	state.settings = REVIEW_ON;
	const agent = turn();
	await editMany(agent, 4);
	expect(await agent.finishNudge(facts({ requestId: name, askReviewer }))).toContain('review it once');
});

test('3 files, or the setting switched off, send no review request', async () => {
	let asked = 0;
	const askReviewer = async () => { asked++; return 'No findings.'; };
	state.settings = REVIEW_ON;
	const small = turn();
	await editMany(small, 3);
	await small.finishNudge(facts({ requestId: 'small', askReviewer }));
	small.release();
	state.settings = { 'teenva.agent.guards.independentReview': false };
	const off = turn();
	await editMany(off, 4);
	await off.finishNudge(facts({ requestId: 'off', askReviewer }));
	expect(asked).toBe(0);
});
