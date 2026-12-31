/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Raw } from '@vscode/prompt-tsx';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CancellationToken } from 'vscode';

const state = { root: '', documents: [] as object[] };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			get workspaceFolders() { return [{ uri: { fsPath: state.root } }]; },
			get textDocuments() { return state.documents; },
			fs: {},
			getConfiguration: () => ({ get: (key: string) => key === 'teenva.agent.codingPolicies.enabled' ? true : undefined }),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { ChatFetchResponseType, ChatLocation } from '../../platform/chat/common/commonTypes';
import type { IChatEndpoint } from '../../platform/networking/common/networking';
import { createCodingAgentTurn, type CodingAgentTurn } from './codingAgentLoopPolicy';

const BLOCKED = /has not been read since it last changed/;
const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) } as unknown as CancellationToken;
const endpoint = { makeChatRequest2: async () => ({ type: ChatFetchResponseType.Success, value: 'Summary of the work.' }) } as unknown as IChatEndpoint;

let file: string;
let session = 0;

beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'read-guard-'));
	state.documents = [];
	file = path.join(state.root, 'a.ts');
	writeFileSync(file, 'one\n');
	session++;
});

afterEach(() => {
	rmSync(state.root, { recursive: true, force: true });
});

const user = (text: string): Raw.ChatMessage => ({ role: Raw.ChatRole.User, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text }] });

/** What the loop sends: each earlier call with its result, then the latest user message. */
function history(ids: string[], last = 'Go on.'): Raw.ChatMessage[] {
	return [
		user('Fix it.'),
		...ids.flatMap((id): Raw.ChatMessage[] => [
			{ role: Raw.ChatRole.Assistant, content: [], toolCalls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
			{ role: Raw.ChatRole.Tool, toolCallId: id, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text: 'one' }] },
		]),
		user(last),
	];
}

async function turn(ids: string[] = [], sessionId = `read-guard-${session}`): Promise<CodingAgentTurn> {
	const agent = createCodingAgentTurn(sessionId, state.root, () => { });
	await agent.compactIfNeeded(history(ids), endpoint, ChatLocation.Agent, token);
	return agent;
}

async function read(agent: CodingAgentTurn, id: string): Promise<void> {
	const call = { id, name: 'read_file', arguments: JSON.stringify({ filePath: file }), isEdit: false, isRead: true };
	expect((await agent.decideToolCall(call)).blockMessage).toBeUndefined();
	await agent.settleToolResult(call, 'one', false, false);
}

function editCall(id: string) {
	return { id, name: 'replace_string_in_file', arguments: JSON.stringify({ filePath: file, oldString: 'one', newString: `two ${id}` }), isEdit: true };
}

async function blockOf(agent: CodingAgentTurn, id: string): Promise<string | undefined> {
	return (await agent.decideToolCall(editCall(id))).blockMessage;
}

test('a file read in an earlier turn and not changed since can be edited', async () => {
	await read(await turn(), 'r1__vscode-1');
	expect(await blockOf(await turn(['r1__vscode-1']), 'e1')).toBeUndefined();
});

test('a file changed outside after the read is blocked', async () => {
	await read(await turn(), 'r1');
	writeFileSync(file, 'changed outside\n');
	expect(await blockOf(await turn(['r1']), 'e1')).toMatch(BLOCKED);
});

test('a read that was compacted away is blocked', async () => {
	const agent = await turn();
	await read(agent, 'r1');
	const compacted = await agent.compactIfNeeded(history(['r1'], '/compact'), endpoint, ChatLocation.Agent, token);
	expect(JSON.stringify(compacted)).toContain('Summary of the work.');
	expect(await blockOf(agent, 'e1')).toMatch(BLOCKED);
});

test('a read that is missing from the messages sent is blocked', async () => {
	await read(await turn(), 'r1');
	expect(await blockOf(await turn([]), 'e1')).toMatch(BLOCKED);
});

test('a read in another session does not count', async () => {
	await read(await turn(), 'r1');
	expect(await blockOf(await turn(['r1'], `read-guard-other-${session}`), 'e1')).toMatch(BLOCKED);
});

test('a second edit is allowed after an own edit that lands only after the tool returned', async () => {
	const agent = await turn();
	await read(agent, 'r1');
	expect(await blockOf(agent, 'e1')).toBeUndefined();
	setTimeout(() => writeFileSync(file, 'two\n'), 120);
	await agent.settleToolResult(editCall('e1'), 'ok', false, false);
	expect(await blockOf(agent, 'e2')).toBeUndefined();
	expect(await blockOf(await turn(['r1', 'e1']), 'e3')).toBeUndefined();
	writeFileSync(file, 'three\n');
	expect(await blockOf(await turn(['r1', 'e1']), 'e4')).toMatch(BLOCKED);
});

test('unsaved editor text counts as the content of the file', async () => {
	await read(await turn(), 'r1');
	state.documents = [{ isDirty: true, uri: { scheme: 'file', fsPath: file }, getText: () => 'typed by the user' }];
	expect(await blockOf(await turn(['r1']), 'e1')).toMatch(BLOCKED);
});

test('a missing file never stops the loop', async () => {
	const agent = await turn();
	rmSync(file);
	await read(agent, 'r1');
	expect(await blockOf(agent, 'e1')).toBeUndefined();
	await agent.settleToolResult(editCall('e1'), 'ok', false, false);
	expect(await blockOf(agent, 'e2')).toBeUndefined();
});
