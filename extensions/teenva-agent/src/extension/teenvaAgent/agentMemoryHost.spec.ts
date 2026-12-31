/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { workspaceIndexDir } from '../../../../../teenva-agent/src/workspace-state.ts';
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
import { subagentMemoryKey } from '../../../../../teenva-agent/src/subagent-memory.ts';
import { createCodingAgentTurn } from './codingAgentLoopPolicy';
import { CoreToolSet, LOAD_TOOLS_NAME } from './codingAgentToolTrim';
import { loopNoteMessage, messageTurnContext, StablePrompt } from './stablePrompt';
import { wrapTurnContext } from '../../../../../teenva-agent/src/stable-prompt.ts';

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

async function searches(size: number) {
	const agent = turn();
	await send(agent, start());
	const messages = [...start()];
	for (let index = 0; index < 6; index++) {
		agent.beginToolRound([{ name: 'grep_search' }]);
		messages.push(...step(`g${index}`, `src/a${index}.ts\n${'z'.repeat(size)}`, 'grep_search', JSON.stringify({ query: `q${index}` })));
	}
	agent.notePromptTokens(messages, 40_000);
	const sent = await send(agent, messages);
	return { sent, memory: agentMemoryFor(state.root, `memory-${session}`)! };
}

test('clearing waits when it would free less than a fifth of the budget', async () => {
	const { sent, memory } = await searches(5_000);
	// Undefined means the prompt goes out unchanged.
	expect(sent).toBeUndefined();
	expect(summaries).toBe(0);
	expect(memory.metrics.clearedResults).toBe(0);
});

test('old results are cleared before the limit', async () => {
	const { sent, memory } = await searches(12_000);
	expect(memory.metrics.clearedResults).toBe(3);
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
	expect(existsSync(path.join(workspaceIndexDir(state.root), 'memory.sqlite'))).toBe(true);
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

const REQUIREMENTS = '# Requirements the server extracted\n\nAcceptance criteria:\n- Stock is issued first\n- Shipping fails without stock\n';

async function stableTurn(withMemory = true, parts = ['# Relevant code (retrieved from the index)\n\nRETRIEVED-CODE', REQUIREMENTS]) {
	const logs: string[] = [];
	const stable = new StablePrompt(withMemory ? 'main' : 'subagent', `memory-${session}`, REQUEST, line => logs.push(line));
	stable.active = true;
	await stable.context.build(async () => parts);
	const agent = createCodingAgentTurn(`memory-${session}`, state.root, line => logs.push(line));
	if (withMemory) {
		agent.setTurnPrompt(REQUEST);
	}
	agent.useStablePrompt(stable);
	const prompt = (system = 'You are the agent.'): Raw.ChatMessage[] => [{ role: Raw.ChatRole.System, content: text(system) }, user(`${wrapTurnContext(stable.context.body)}\n<userRequest>${REQUEST}</userRequest>`)];
	return { agent, stable, logs, prompt };
}

test('the system prompt stays fixed and later changes go on the latest tool result', async () => {
	const { agent, stable, prompt } = await stableTurn();
	await send(agent, prompt());
	stable.context.expect(Promise.resolve('LATE-CODE'));
	await Promise.resolve();
	const changed = '# Rules\n\nNew rule';
	const one = [...prompt(changed), ...step('a', 'first', 'get_errors', '{}')];
	const sent = (await send(agent, one))!;
	expect(sent[0]).toEqual(prompt()[0]);
	expect(shown([sent[1]])).not.toContain('LATE-CODE');
	expect(shown([sent[3]])).toMatch(/New rule[\s\S]*LATE-CODE/);
	const later = (await send(agent, [...one, ...step('b', 'second', 'get_errors', '{}')]))!;
	expect(later[0]).toEqual(prompt()[0]);
	expect(shown([later[3]])).toContain('LATE-CODE');
	expect(shown([later[5]])).not.toContain('LATE-CODE');
});

test('the task state finds the requirements in the turn context', async () => {
	const { agent, prompt } = await stableTurn();
	await send(agent, prompt());
	expect(agentMemoryFor(state.root, `memory-${session}`)!.task.requirements.map(item => item.text)).toEqual(['Stock is issued first', 'Shipping fails without stock']);
});

test('the task state finds requirements that arrived late', async () => {
	const { agent, stable, prompt } = await stableTurn(true, []);
	const plain = [prompt()[0], user(`<userRequest>${REQUEST}</userRequest>`)];
	await send(agent, plain);
	stable.context.expect(Promise.resolve(REQUIREMENTS));
	await Promise.resolve();
	await send(agent, [...plain, ...step('a', 'first', 'get_errors', '{}')]);
	expect(agentMemoryFor(state.root, `memory-${session}`)!.task.requirements).toHaveLength(2);
});

test('compaction keeps this turn\'s context and drops earlier ones', async () => {
	const { agent, stable, logs, prompt } = await stableTurn();
	const earlier = [user(`${wrapTurnContext('EARLIER-CONTEXT')}\n<userRequest>An earlier task</userRequest>`), { role: Raw.ChatRole.Assistant, content: text('Done.') } as Raw.ChatMessage];
	const begin = [prompt()[0], ...earlier, prompt()[1]];
	expect(shown(await send(agent, begin))).toContain('EARLIER-CONTEXT');
	const first = await read(agent, 'a');
	stable.context.expect(Promise.resolve('LATE-CODE'));
	await Promise.resolve();
	await send(agent, [...begin, ...step('a', first)]);
	const big = [...begin, ...step('a', first), ...step('b', 'x'.repeat(60_000), 'get_errors', '{}'), ...step('c', 'y'.repeat(38_000), 'get_errors', '{}'), ...step('d', 'last', 'get_errors', '{}')];
	const compacted = (await send(agent, big))!;
	stable.record(compacted, []);
	expect(shown(compacted)).toContain('Working code');
	expect(shown(compacted)).not.toContain('EARLIER-CONTEXT');
	expect(compacted.map(messageTurnContext).join('')).toMatch(/RETRIEVED-CODE[\s\S]*LATE-CODE/);
	const next = await send(agent, [...big, ...step('e', 'next', 'get_errors', '{}')]);
	expect(shown(next).split('RETRIEVED-CODE')).toHaveLength(2);
	expect(logs.some(line => line.startsWith('[PromptCache]'))).toBe(true);
});

test('a subagent keeps its context through compaction', async () => {
	const { agent: unused, stable, prompt } = await stableTurn(false);
	void unused;
	const key = subagentMemoryKey(`memory-${session}`, 'child');
	const agent = createCodingAgentTurn(`memory-${session}`, state.root, () => { }, key);
	agent.setTurnPrompt(REQUEST, true);
	agent.useStablePrompt(stable);
	await send(agent, prompt());
	const first = await read(agent, 'a');
	const compacted = await send(agent, [...prompt(), ...step('a', first), ...step('b', 'x'.repeat(60_000), 'get_errors', '{}'), ...step('c', 'y'.repeat(38_000), 'get_errors', '{}'), ...step('d', 'last', 'get_errors', '{}')]);
	expect(summaries).toBe(0);
	expect(shown(compacted)).toContain('Working code');
	expect(shown(compacted)).toContain('RETRIEVED-CODE');
	expect(agentMemoryFor(state.root, `memory-${session}`)).not.toBe(agentMemoryFor(state.root, key));
});

test('two subagents keep separate task states, and the main agent receives cleared reads', async () => {
	const main = turn();
	await send(main, start());
	const one = createCodingAgentTurn(`memory-${session}`, state.root, () => { }, subagentMemoryKey(`memory-${session}`, 'one'));
	const two = createCodingAgentTurn(`memory-${session}`, state.root, () => { }, subagentMemoryKey(`memory-${session}`, 'two'));
	one.setTurnPrompt('Read shipments');
	two.setTurnPrompt('Read labels');
	await send(one, start());
	await send(two, start());
	await read(one, 's1');
	const oneMemory = agentMemoryFor(state.root, subagentMemoryKey(`memory-${session}`, 'one'))!;
	const twoMemory = agentMemoryFor(state.root, subagentMemoryKey(`memory-${session}`, 'two'))!;
	expect(oneMemory.task.reads.all.length).toBeGreaterThan(0);
	expect(twoMemory.task.reads.all.length).toBe(0);
	expect(agentMemoryFor(state.root, `memory-${session}`)!.task.reads.all.length).toBe(0);
	oneMemory.task.addFinding({ text: 'shipOrder issues stock before shipping', path: 'src/shipments.ts' });
	const handed = await main.settleToolResult({ id: 'one__vscode-1', name: 'runSubagent', arguments: '{}', isEdit: false, isSubagent: true }, 'done', false, false);
	expect(handed.text).toContain('shipOrder issues stock');
	expect(handed.text).toContain('cleared');
	const mainMemory = agentMemoryFor(state.root, `memory-${session}`)!;
	expect(mainMemory.task.reads.all.some(entry => entry.cleared && entry.path.includes('shipments'))).toBe(true);
	const again = await read(main, 'later');
	expect(again).toContain('outline:');
});

test('loading a tool is logged as the cause of the next cache miss', async () => {
	const { agent, stable, logs, prompt } = await stableTurn();
	const tools = ['read_file', 'web_search', 'speak', 'call_graph', 'repo_intel', 'memory', 'ocr_image'].map(name => ({ name, description: name }));
	const sent = () => agent.toolsForRequest(tools).map(tool => ({ name: tool.name, definition: tool.description }));
	stable.record(prompt(), sent());
	await agent.ownToolResult(LOAD_TOOLS_NAME, JSON.stringify({ names: ['speak'] }));
	stable.record(prompt(), sent());
	expect(logs.join('\n')).toMatch(/load_tools added speak; the next request reprocesses/);
	expect(logs.at(-1)).toMatch(/cache=miss changed=tools:\+speak,~load_tools reason=load_tools/);
	expect(new CoreToolSet().select(tools, { prompt: 'Analyze the architecture of this project' }).map(tool => tool.name)).toContain('repo_intel');
});

test('compaction keeps a pending loop note behind the request', async () => {
	const { agent, prompt } = await stableTurn();
	await send(agent, prompt());
	const first = await read(agent, 'a');
	const reply: Raw.ChatMessage = { role: Raw.ChatRole.Assistant, content: text('Done.') };
	const big = [...prompt(), ...step('a', first), reply, loopNoteMessage('OLD-NOTE'), ...step('b', 'x'.repeat(60_000), 'get_errors', '{}'), ...step('c', 'y'.repeat(38_000), 'get_errors', '{}'), loopNoteMessage('NEW-NOTE')];
	const compacted = (await send(agent, big))!;
	expect(shown(compacted)).toContain('Working code');
	expect(shown(compacted)).not.toContain('OLD-NOTE');
	expect(shown([compacted.at(-1)!])).toContain('NEW-NOTE');
	expect(shown(compacted)).toContain(REQUEST);
	expect(shown(await send(agent, [...big, ...step('d', 'next', 'get_errors', '{}')])).split('NEW-NOTE')).toHaveLength(2);
});
