/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Raw } from '@vscode/prompt-tsx';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CancellationToken } from 'vscode';

const state = { root: '' };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			get workspaceFolders() { return [{ uri: { fsPath: state.root } }]; },
			textDocuments: [],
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
import { agentMemoryFor, releaseAgentMemory, resetAgentMemory, restoreAgentMemory } from './agentMemoryHost';
import { createCodingAgentTurn } from './codingAgentLoopPolicy';
import { CoreToolSet, LOAD_TOOLS_NAME } from './codingAgentToolTrim';

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) } as unknown as CancellationToken;
let summaries = 0;
const endpoint = { model: 'teenva-ai', makeChatRequest2: async () => ({ type: ChatFetchResponseType.Success, value: `Summary ${++summaries}.` }) } as unknown as IChatEndpoint;
let session = 0;

const fn = (name: string, body: string) => [`export function ${name}(input: number) {`, `  ${body}`, ...Array.from({ length: 30 }, (_, i) => `  const value${i} = ${i};`), '  return input;', '}', ''].join('\n');
const SOURCE = [fn('listCarriers', 'const carriers = [];'), fn('shipOrder', 'issueStock(input);'), fn('printLabel', 'const label = 1;'), fn('cancelPickup', 'const pickup = 2;'), fn('trackParcel', 'const parcel = 3;')].join('\n');
const REQUEST = 'Fix `shipOrder` so that stock is issued before shipping.';

beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'memory-host-'));
	mkdirSync(path.join(state.root, 'src'));
	writeFileSync(path.join(state.root, 'src', 'shipments.ts'), SOURCE);
	summaries = 0;
	session++;
});

afterEach(() => {
	resetAgentMemory();
	rmSync(state.root, { recursive: true, force: true });
});

const text = (value: string) => [{ type: Raw.ChatCompletionContentPartKind.Text as const, text: value }];
const user = (value: string): Raw.ChatMessage => ({ role: Raw.ChatRole.User, content: text(value) });
const readArgs = () => JSON.stringify({ filePath: path.join(state.root, 'src', 'shipments.ts'), startLine: 1, endLine: 400 });
const step = (id: string, output: string, name = 'read_file', args = readArgs()): Raw.ChatMessage[] => [
	{ role: Raw.ChatRole.Assistant, content: [], toolCalls: [{ id, type: 'function', function: { name, arguments: args } }] },
	{ role: Raw.ChatRole.Tool, toolCallId: id, content: text(output) },
];
const start = (): Raw.ChatMessage[] => [{ role: Raw.ChatRole.System, content: text('You are the agent.') }, user(`<userRequest>${REQUEST}</userRequest>`)];
const shown = (messages: Raw.ChatMessage[] | undefined) => JSON.stringify(messages ?? '');
const send = (agent: ReturnType<typeof createCodingAgentTurn>, messages: Raw.ChatMessage[]) => agent.compactIfNeeded(messages, endpoint, ChatLocation.Agent, token);

function turn() {
	const agent = createCodingAgentTurn(`memory-${session}`, state.root, () => { });
	agent.setTurnPrompt(REQUEST);
	return agent;
}

async function read(agent: ReturnType<typeof createCodingAgentTurn>, id: string): Promise<string> {
	agent.beginToolRound([{ name: 'read_file' }]);
	return (await agent.settleToolResult({ id: `${id}__vscode-1`, name: 'read_file', arguments: readArgs(), isEdit: false }, SOURCE, false, false)).text;
}

test('a wide read is focused and a repeated one is not sent again', async () => {
	const agent = turn();
	await send(agent, start());
	const first = await read(agent, 'a');
	expect(first).toContain('export function shipOrder');
	expect(first).toContain('outline:');
	const prompt = [...start(), ...step('a', first)];
	await send(agent, prompt);
	const second = await read(agent, 'b');
	expect(second).not.toBe(first);
	await send(agent, [...prompt, ...step('b', second)]);
	expect(await read(agent, 'c')).toContain('Continue with');
});

test('compaction rebuilds from the task state without a model call', async () => {
	const agent = turn();
	await send(agent, start());
	const first = await read(agent, 'a');
	const big = [...start(), ...step('a', first), ...step('b', 'x'.repeat(60_000), 'get_errors', '{}'), ...step('c', 'y'.repeat(38_000), 'get_errors', '{}'), ...step('d', 'last', 'get_errors', '{}')];
	const compacted = await send(agent, big);
	expect(summaries).toBe(0);
	expect(shown(compacted)).toContain('Working code');
	expect(shown(compacted)).toContain('last');
	expect(shown(compacted)).not.toContain('xxxxxxxx');
	expect(shown(compacted).split(REQUEST)).toHaveLength(2);
	expect(compacted!.filter(message => message.role === Raw.ChatRole.System)).toHaveLength(1);
	const next = await send(agent, [...big, ...step('e', 'next', 'get_errors', '{}')]);
	expect(shown(next)).toContain('Working code');
	expect(shown(next)).toContain('next');
});

test('old results are cleared before the limit', async () => {
	const agent = turn();
	await send(agent, start());
	const messages = [...start()];
	for (let index = 0; index < 6; index++) {
		agent.beginToolRound([{ name: 'grep_search' }]);
		messages.push(...step(`g${index}`, `src/a${index}.ts\n${'z'.repeat(5_000)}`, 'grep_search', JSON.stringify({ query: `q${index}` })));
	}
	agent.notePromptTokens(messages, 40_000);
	const sent = await send(agent, messages);
	expect(summaries).toBe(0);
	expect(shown(sent)).toContain('grep_search q0, cleared');
	expect(shown(sent)).toContain('src/a5.ts\\nzzz');
});

test('the request is put back when the compacted prompt lost it', async () => {
	const agent = createCodingAgentTurn(`memory-${session}`, state.root, () => { });
	agent.setTurnPrompt(REQUEST, false);
	const messages = [start()[0], ...step('a', 'x'.repeat(60_000)), ...step('b', 'y'.repeat(38_000))];
	expect(shown(await send(agent, messages))).toContain(REQUEST);
});

test('the task survives the turn and is freed with the chat', async () => {
	const agent = turn();
	await send(agent, start());
	expect(await agent.ownToolResult('remember_task', JSON.stringify({ text: 'Keep one transaction', kind: 'decision' }))).toContain('saved');
	await agent.archivePrompt(start(), 'Done.');
	expect(existsSync(path.join(state.root, '.teenva', 'index', 'memory.sqlite'))).toBe(true);
	const memory = agentMemoryFor(state.root, `memory-${session}`)!;
	expect(memory.task.decisions).toHaveLength(1);
	releaseAgentMemory(`memory-${session}`);
	const again = agentMemoryFor(state.root, `memory-${session}`)!;
	expect(again).not.toBe(memory);
	await restoreAgentMemory(again, `memory-${session}`);
	expect(again.task.decisions).toHaveLength(1);
});

test('core tools are sent and the others load on request', () => {
	const tools = ['read_file', 'grep_search', 'run_in_terminal', 'web_search', 'speak', 'call_graph', 'repo_intel', 'memory'].map(name => ({ name, description: name }));
	const core = new CoreToolSet();
	const names = () => core.select(tools).map(tool => tool.name);
	expect(names()).toEqual(['read_file', 'grep_search', 'run_in_terminal', LOAD_TOOLS_NAME]);
	expect(core.load(JSON.stringify({ names: ['web_search'] }))).toContain('web_search');
	expect(names()).toContain('web_search');
	const agent = turn();
	expect(agent.toolsForRequest(tools).map(tool => tool.name)).toContain('remember_task');
});
