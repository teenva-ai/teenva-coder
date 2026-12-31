/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Raw } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ChatFetchResponseType, type ChatResponse } from '../../platform/chat/common/commonTypes';
import { MockEndpoint } from '../../platform/endpoint/test/node/mockEndpoint';
import type { IResponseDelta } from '../../platform/networking/common/fetch';
import type { IMakeChatRequestOptions } from '../../platform/networking/common/networking';
import { DisposableStore } from '../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../util/vs/platform/instantiation/common/instantiation';
import { CopilotLanguageModelWrapper } from '../conversation/vscode-node/languageModelAccess';
import { RepeatGuard } from './repeatGuard';
import { createExtensionUnitTestingServices } from '../test/node/services';

const PASSAGE = 'Wait, the test still fails because the pattern keeps its slash. Let me look at the function again to see where it is removed.\n';
const disposables = new DisposableStore();
let wrapper: CopilotLanguageModelWrapper;
let insta: IInstantiationService;

beforeEach(() => {
	const services = createExtensionUnitTestingServices(disposables);
	insta = services.createTestingAccessor().get(IInstantiationService);
	wrapper = disposables.add(insta.createInstance(CopilotLanguageModelWrapper));
});
afterEach(() => disposables.clear());

type Reply = Partial<IResponseDelta>[];
const loopIn = (part: 'thinking' | 'text'): Reply => Array.from({ length: 200 }, () => part === 'text' ? { text: PASSAGE } : { text: '', thinking: { id: 't', text: PASSAGE } });

/** Runs one request against a model that gives these replies, one after the other. */
async function ask(messages: vscode.LanguageModelChatMessage[], replies: Reply[], user = new vscode.CancellationTokenSource()) {
	const sent: Raw.ChatMessage[][] = [];
	let chunks = 0;
	const endpoint = insta.createInstance(MockEndpoint, 'gpt-4.1');
	endpoint.makeChatRequest2 = async (options: IMakeChatRequestOptions, token): Promise<ChatResponse> => {
		sent.push(options.messages);
		for (const delta of replies[Math.min(sent.length, replies.length) - 1]) {
			if (token.isCancellationRequested) {
				return { type: ChatFetchResponseType.Canceled, reason: 'canceled', requestId: 'r', serverRequestId: undefined };
			}
			chunks++;
			await options.finishedCb?.('', 0, { text: '', ...delta });
		}
		return { type: ChatFetchResponseType.Success, value: '', requestId: 'r', serverRequestId: undefined, usage: undefined, resolvedModel: 'm' };
	};
	const parts: vscode.LanguageModelResponsePart2[] = [];
	await wrapper.provideLanguageModelResponse(endpoint, messages, { requestInitiator: 'core', tools: [], toolMode: vscode.LanguageModelChatToolMode.Auto }, 'core', { report: part => parts.push(part) }, user.token);
	const text = parts.map(part => part instanceof vscode.LanguageModelTextPart ? part.value : '').join('');
	const calls = parts.filter(part => part instanceof vscode.LanguageModelToolCallPart).length;
	return { sent: sent.map(request => JSON.stringify(request)), text, calls, chunks };
}

const user = (text: string) => new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.User, [new vscode.LanguageModelTextPart(text)]);
function step(id: number, input: object, result = 'not found', name = 'replace_string_in_file'): vscode.LanguageModelChatMessage[] {
	return [
		new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.Assistant, [new vscode.LanguageModelToolCallPart(`c${id}`, name, input)]),
		new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.User, [new vscode.LanguageModelToolResultPart(`c${id}`, [new vscode.LanguageModelTextPart(result)])]),
	];
}
const sameEdits = (count: number) => [user('Fix the slash.'), ...Array.from({ length: count }, (_, i) => step(i, { filePath: 'a.ts', oldString: 'x' })).flat()];
const done: Reply = [{ text: 'Done.' }];

for (const part of ['thinking', 'text'] as const) {
	test(`a reply whose ${part} repeats is cut, and the model is told`, async () => {
		const { sent, text, chunks } = await ask([user('Fix the slash.')], [loopIn(part), done]);
		expect(sent).toHaveLength(2);
		expect(chunks).toBeLessThan(8);
		expect(sent[0]).not.toContain('was stopped because');
		expect(sent[1]).toContain(`Your reply was stopped because its ${part} repeated`);
		expect(text.endsWith('Done.')).toBe(true);
	});
}

test('after the third cut the turn ends with a message', async () => {
	const { sent, text, calls } = await ask([user('Fix the slash.')], [loopIn('thinking')]);
	expect(sent).toHaveLength(3);
	expect(text).toContain('I stopped here because the model kept repeating itself');
	expect(calls).toBe(0);
});

test('a tool input that never ends is cut and its call does not run', async () => {
	let input = '{"content":"';
	const endless: Reply = Array.from({ length: 300 }, () => ({ copilotToolCallStreamUpdates: [{ id: 'c', name: 'create_file', arguments: input += 'export const value = compute(input);\\n' }] }));
	const { sent, calls } = await ask([user('Write it.')], [[...endless, { copilotToolCalls: [{ id: 'c', name: 'create_file', arguments: '{}' }] }], done]);
	expect(sent).toHaveLength(2);
	expect(sent[1]).toContain('its tool input repeated');
	expect(calls).toBe(0);
});

test('the same edit a third time: the model is told before its next step', async () => {
	expect((await ask(sameEdits(2), [done])).sent[0]).not.toContain('the same step');
	expect((await ask(sameEdits(3), [done])).sent[0]).toContain('You have done the same step 3 times');
});

test('still the same edit after three warnings: no more requests', async () => {
	const { sent, text } = await ask(sameEdits(6), [done]);
	expect(sent).toHaveLength(0);
	expect(text).toContain('I stopped here');
});

test('a new request of the user starts again', async () => {
	const { sent } = await ask([...sameEdits(6), new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.Assistant, [new vscode.LanguageModelTextPart('I could not do it.')]), user('Try once more.')], [done]);
	expect(sent).toHaveLength(1);
	expect(sent[0]).not.toContain('the same step');
});

test('a note after a tool result does not hide the repeats', async () => {
	expect((await ask([...sameEdits(3), user('<reminder>Be brief.</reminder>')], [done])).sent[0]).toContain('the same step 3 times');
});

test('four identical reads in one reply stop the turn', async () => {
	const same = JSON.stringify({ filePath: 'a.ts' });
	const calls: Reply = Array.from({ length: 4 }, (_, i) => ({ copilotToolCalls: [{ id: `r${i}`, name: 'read_file', arguments: same }] }));
	const { sent, text } = await ask([user('Read it.')], [calls]);
	expect(sent).toHaveLength(1);
	expect(text).toContain('I stopped here');
});

test('Ask mode cuts thinking at the cap and retries once', () => {
	const guard = RepeatGuard.create([user('Look.')], false, { mode: 'Ask' })!;
	const long = Array.from({ length: 800 }, (_, i) => `Need to inspect module ${i} before answering.`).join(' ');
	expect(guard.read({ text: '', thinking: { id: 't', text: long } })).toBe(true);
	expect(guard.afterCut()).toContain('thinking cap');
	expect(guard.stop).toBeUndefined();
	expect(guard.read({ text: '', thinking: { id: 't', text: long } })).toBe(true);
	expect(guard.afterCut()).toContain('thinking cap');
	expect(guard.stop).toContain('thinking limit');
});

test('thinking past the cap is cut once, then the retry may finish', async () => {
	const long = Array.from({ length: 800 }, (_, i) => `Need to inspect module ${i} before answering.`).join(' ');
	const { sent, text } = await ask(
		[user('Look.')],
		[[{ thinking: { id: 't', text: long } }, { text: 'Done.' }]],
	);
	// Without Ask or a research subagent the Agent cap does not apply to thinking.
	expect(sent).toHaveLength(1);
	expect(text).toContain('Done.');
});

test('a long file edit is not stopped by the read and search caps', async () => {
	let input = '{"content":"';
	const body = 'export const value = compute(input);\\n';
	const edits: Reply = Array.from({ length: 40 }, () => ({ copilotToolCallStreamUpdates: [{ id: 'c', name: 'create_file', arguments: input += body }] }));
	const { sent, text } = await ask([user('Write it.')], [[...edits, { copilotToolCalls: [{ id: 'c', name: 'create_file', arguments: input + '"}' }] }, done[0]]]);
	expect(text).toContain('Done.');
	expect(sent.length).toBeGreaterThanOrEqual(1);
});

test('a normal reply passes unchanged, and the user can still cancel', async () => {
	const { sent, text } = await ask([user('Hi')], [[{ text: 'All ' }, { text: 'good.' }]]);
	expect(sent).toHaveLength(1);
	expect(text).toBe('All good.');
	const source = new vscode.CancellationTokenSource();
	const slow: Reply = [{ text: 'All ' }, { get text() { source.cancel(); return 'good.'; } }, { text: ' More.' }];
	await expect(ask([user('Hi')], [slow], source)).rejects.toThrow();
});
