/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, rmSync } from 'node:fs';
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
import { createCodingAgentTurn } from './codingAgentLoopPolicy';

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) } as unknown as CancellationToken;
let summaries = 0;
const endpoint = { model: 'teenva-ai', makeChatRequest2: async () => ({ type: ChatFetchResponseType.Success, value: `Summary ${++summaries}.` }) } as unknown as IChatEndpoint;
let session = 0;

beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'compacted-'));
	summaries = 0;
	session++;
});

afterEach(() => {
	rmSync(state.root, { recursive: true, force: true });
});

const text = (value: string) => [{ type: Raw.ChatCompletionContentPartKind.Text as const, text: value }];
const user = (value: string): Raw.ChatMessage => ({ role: Raw.ChatRole.User, content: text(value) });
/** One step: a call and a result of `size` characters. */
const step = (id: string, size: number): Raw.ChatMessage[] => [
	{ role: Raw.ChatRole.Assistant, content: [], toolCalls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
	{ role: Raw.ChatRole.Tool, toolCallId: id, content: text(`${id}:${'x'.repeat(size)}`) },
];
const start = [{ role: Raw.ChatRole.System, content: text('You are the agent.') } as Raw.ChatMessage, user('Make a plan.')];
const agentTurn = () => createCodingAgentTurn(`compacted-${session}`, state.root, () => { });
const shown = (messages: Raw.ChatMessage[] | undefined) => JSON.stringify(messages ?? '');
const send = (agent: ReturnType<typeof agentTurn>, messages: Raw.ChatMessage[]) => agent.compactIfNeeded(messages, endpoint, ChatLocation.Agent, token);

test('a compacted history is used for the next steps and not compacted again', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 40_000), ...step('b', 40_000), ...step('c', 30_000)];
	const compacted = await send(agent, first);
	expect(summaries).toBe(1);
	// The newest result was not read yet, so it stays although it is larger than the tail.
	expect(shown(compacted)).toContain('c:xxx');
	expect(shown(compacted)).not.toContain('a:xxx');

	const next = await send(agent, [...first, ...step('d', 10_000)]);
	expect(summaries).toBe(1);
	expect(shown(next)).toContain('Summary 1.');
	expect(shown(next)).toContain('c:xxx');
	expect(shown(next)).toContain('d:xxx');
	expect(shown(next)).not.toContain('a:xxx');
	expect(shown(next).split('Make a plan.')).toHaveLength(2);
});

test('a second compaction builds on the first one', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 60_000), ...step('b', 38_000)];
	await send(agent, first);
	const next = await send(agent, [...first, ...step('c', 38_000), ...step('d', 38_000)]);
	expect(summaries).toBe(2);
	expect(shown(next)).toContain('Summary 2.');
	expect(shown(next)).not.toContain('Summary 1.');
	expect(shown(next)).toContain('d:xxx');
	expect(shown(next).split('Make a plan.')).toHaveLength(2);
});

test('/compact runs once, not before every step of the turn', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 1_000), user('/compact')];
	await send(agent, first);
	await send(agent, [...first, ...step('b', 1_000)]);
	expect(summaries).toBe(1);
});

test('the real token count of the last request decides, not the character estimate', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 80_000)];
	expect(await send(agent, first)).toBeUndefined();
	agent.notePromptTokens(first, 24_000);
	expect(await send(agent, [...first, ...step('b', 20_000)])).toBeUndefined();
	agent.notePromptTokens(first, 40_000);
	expect(await send(agent, [...first, ...step('b', 20_000)])).toBeDefined();
	expect(summaries).toBe(1);
});

test('the measured token ratio is kept across a compaction', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 4_000)];
	agent.notePromptTokens(first, Math.max(1, Math.ceil(JSON.stringify(first).length / 4)));
	const compacted = await send(agent, [...first, user('/compact')]);
	expect(compacted).toBeDefined();
	expect(summaries).toBe(1);
	// At 2 characters per token this addition is over the budget. At the measured ratio of about 4 it stays under.
	expect(await send(agent, [...compacted!, ...step('c', 80_000)])).toBeUndefined();
	expect(summaries).toBe(1);
});

test('a summary cut off at the limit is kept', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 60_000), ...step('b', 38_000)];
	const cut = { model: 'teenva-ai', makeChatRequest2: async () => ({ type: ChatFetchResponseType.Length, truncatedValue: 'CUT-OFF-SUMMARY', reason: 'length', requestId: 'r', serverRequestId: undefined }) } as unknown as IChatEndpoint;
	const compacted = await agent.compactIfNeeded(first, cut, ChatLocation.Agent, token);
	expect(shown(compacted)).toContain('CUT-OFF-SUMMARY');
	expect(shown(compacted)).not.toContain('Make a plan.\n\nOLD');
});

test('the refreshed workspace block stays inside the summary message', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 60_000), ...step('b', 38_000)];
	const compacted = (await send(agent, first))!;
	expect(compacted.filter(message => message.role === Raw.ChatRole.System)).toHaveLength(1);
	expect(shown([compacted[1]])).toContain('Summary 1.');
});

test('a message sent while the agent works is kept', async () => {
	const agent = agentTurn();
	const first = [...start, ...step('a', 60_000), ...step('b', 38_000)];
	await send(agent, first);
	expect(shown(await send(agent, [...first, user('Use the CLI only.')]))).toContain('Use the CLI only.');
});
