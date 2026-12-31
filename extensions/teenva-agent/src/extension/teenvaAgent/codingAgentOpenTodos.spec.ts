/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { beforeEach, expect, test, vi } from 'vitest';

const state = {
	loop: true,
	openTodos: true,
	finishChecks: false,
	staleRenames: false,
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	class FileSystemError extends Error {
		code = 'FileNotFound';
	}
	const overrides = {
		...actual,
		FileSystemError,
		Uri: { parse: (value: string) => ({ toString: () => value, fsPath: value, path: value }), file: (value: string) => ({ toString: () => value, fsPath: value, path: value }) },
		workspace: {
			workspaceFolders: [{ uri: { fsPath: '/nonexistent' } }],
			textDocuments: [],
			fs: {
				readFile: async () => new TextEncoder().encode('const x = 1;\n'),
				stat: async () => ({}),
			},
			getConfiguration: () => ({
				get: (key: string) => {
					switch (key) {
						case 'teenva.agent.codingPolicies.enabled': return state.loop;
						case 'teenva.agent.guards.openTodos': return state.openTodos;
						case 'teenva.agent.guards.finishChecks': return state.finishChecks;
						case 'teenva.agent.guards.staleRenames': return state.staleRenames;
						default: return undefined;
					}
				},
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { openTodosCheck, resetFinishGateLedger, taskCompleteGate, type TaskCompleteGateInput } from './codingAgentFinishGate';

const OPEN = [
	{ content: 'write the parser', status: 'completed' },
	{ content: 'add the tests', status: 'in-progress' },
	{ content: 'update the docs', status: 'not-started' },
];

function input(extra: Partial<TaskCompleteGateInput> = {}): TaskCompleteGateInput {
	return {
		requestSeen: true,
		modeName: 'Agent',
		prompt: 'Add a parser with tests and docs',
		requestId: 'r1',
		touchedFiles: [{ uri: 'file:///w/a.ts', path: '/w/a.ts' }],
		diagnostics: [],
		summary: 'Done.',
		assistantTexts: ['working'],
		todos: OPEN,
		...extra,
	};
}

beforeEach(() => {
	state.loop = true;
	state.openTodos = true;
	state.finishChecks = false;
	state.staleRenames = false;
	resetFinishGateLedger();
});

test('refuses once with the open todos, then finishes with a note', async () => {
	const first = await taskCompleteGate(input());
	expect(first.refusal).toMatch(/^task_complete blocked once: 2 todos are still open/);
	expect(first.refusal).toContain('[in-progress] add the tests');
	expect(first.refusal).toContain('[not-started] update the docs');
	expect(first.refusal).not.toContain('write the parser');
	expect(first.refusal).toContain('why it is dropped');

	const second = await taskCompleteGate(input());
	expect(second.refusal).toBeUndefined();
	expect(second.unreachable.join('\n')).toMatch(/todo check: 2 todo\(s\) were still open/);
});

test('finishes at once when the model closed the list after the nudge', async () => {
	await taskCompleteGate(input());
	const done = OPEN.map(todo => ({ ...todo, status: 'completed' }));
	expect(await taskCompleteGate(input({ todos: done }))).toEqual({ unreachable: [] });
});

test('lists at most 8 open todos', async () => {
	const many = Array.from({ length: 10 }, (_, index) => ({ content: `step ${index + 1}`, status: 'not-started' }));
	const decision = await taskCompleteGate(input({ todos: many }));
	expect(decision.refusal).toContain('step 8');
	expect(decision.refusal).not.toContain('step 9\n');
	expect(decision.refusal).toContain('and 2 more');
});

test('no false positives: empty list, closed list, no list', async () => {
	expect(await taskCompleteGate(input({ todos: [] }))).toEqual({ unreachable: [] });
	expect(await taskCompleteGate(input({ todos: [{ content: 'a', status: 'completed' }] }))).toEqual({ unreachable: [] });
	expect(await taskCompleteGate(input({ todos: undefined }))).toEqual({ unreachable: [] });
});

test('plan mode, ask mode and a read-only turn are left alone', async () => {
	expect(openTodosCheck(input({ modeName: 'Plan' }))).toEqual({});
	expect(openTodosCheck(input({ modeName: 'Ask' }))).toEqual({});
	expect(openTodosCheck(input({ touchedFiles: [] }))).toEqual({});
	expect((await taskCompleteGate(input({ touchedFiles: [] }))).refusal).toBeUndefined();
});

test('a /goal run is left to its own checks', async () => {
	const decision = await taskCompleteGate(input({ prompt: '/goal Add a parser\ncheck: src/parser.ts' }));
	expect(decision).toEqual({ unreachable: [] });
	// The same prompt without a file check is an ordinary turn.
	expect((await taskCompleteGate(input({ prompt: '/goal Add a parser', requestId: 'plain' }))).refusal).toContain('still open');
});

test('the setting turns it off', async () => {
	state.openTodos = false;
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
});

test('each turn is asked once on its own', async () => {
	expect((await taskCompleteGate(input({ requestId: 'a' }))).refusal).toBeDefined();
	expect((await taskCompleteGate(input({ requestId: 'b' }))).refusal).toBeDefined();
	expect((await taskCompleteGate(input({ requestId: 'a' }))).refusal).toBeUndefined();
});

test('without a turn id it can only warn', async () => {
	const decision = await taskCompleteGate({ ...input(), requestId: undefined, prompt: undefined });
	expect(decision.refusal).toBeUndefined();
	expect(decision.unreachable.join('\n')).toMatch(/todo check/);
});

test('the loop switch off refuses nothing', async () => {
	state.loop = false;
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
});
