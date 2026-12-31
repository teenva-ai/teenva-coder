/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ChatRequest, LanguageModelToolInformation } from 'vscode';
import { IChatHookService } from '../../../../platform/chat/common/chatHookService';
import { ChatFetchResponseType } from '../../../../platform/chat/common/commonTypes';
import { IEndpointProvider } from '../../../../platform/endpoint/common/endpointProvider';
import { NoopOTelService } from '../../../../platform/otel/common/noopOtelService';
import { createDefaultOTelConfig } from '../../../../platform/otel/common/otelConfig';
import { IOTelService } from '../../../../platform/otel/common/otelService';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { Conversation, Turn } from '../../../prompt/common/conversation';
import { IBuildPromptResult, nullRenderPromptResult } from '../../../prompt/node/intents';
import type { AgentStopFacts, CodingAgentTurn, ReviewTools } from '../../../teenvaAgent/codingAgentLoopPolicy';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { IToolCallingLoopOptions, IToolCallSingleResult, ToolCallingLoop } from '../../node/toolCallingLoop';
import { MockChatHookService } from './mockChatHookService';
import { isLoopNote, markLoopNote } from '../../../../../../../teenva-agent/src/stable-prompt.ts';
import { withFinalAnswer } from '../../../../../../../teenva-agent/src/finish-guard.ts';

class FinishNudgeLoop extends ToolCallingLoop<IToolCallingLoopOptions> {
	readonly queries: string[] = [];
	readonly facts: AgentStopFacts[] = [];
	verify: string[] = [];
	finish: string[] = [];
	notes: string[] = [];
	afterRound: () => void = () => { };

	/** One model round that stops without calling a tool. */
	override async runOne(): Promise<IToolCallSingleResult> {
		this.queries.push(this.createPromptContext([], undefined).query);
		this.notes = this.currentToolCallRounds.flatMap(round => round.hookContext ?? []);
		this.afterRound();
		const response = `answer ${this.queries.length}`;
		return {
			response: { type: ChatFetchResponseType.Success, value: [response] },
			round: { id: response, response, toolCalls: [], toolInputRetry: 0 },
			lastRequestMessages: [],
			availableTools: [],
		} as unknown as IToolCallSingleResult;
	}

	protected override codingAgentPolicies(): CodingAgentTurn {
		return {
			verificationNudge: () => this.verify.shift(),
			finishNudge: async (facts: AgentStopFacts) => {
				this.facts.push(facts);
				return this.finish.shift();
			},
			appendTurnMetrics: async () => { },
			endTurn: async () => { },
			archivePrompt: async () => { },
			release: () => { },
		} as unknown as CodingAgentTurn;
	}

	protected override async buildPrompt(): Promise<IBuildPromptResult> {
		return nullRenderPromptResult();
	}

	protected override async getAvailableTools(): Promise<LanguageModelToolInformation[]> {
		return [];
	}

	protected override async fetch(): Promise<never> {
		throw new Error('not used');
	}
}

let disposables: DisposableStore;
let instantiationService: IInstantiationService;
let hooks: MockChatHookService;
let reviewRequests: unknown[];
let reviewReply: () => Promise<unknown>;

beforeEach(() => {
	disposables = new DisposableStore();
	hooks = new MockChatHookService();
	const services = disposables.add(createExtensionUnitTestingServices());
	services.define(IChatHookService, hooks);
	services.define(IOTelService, new NoopOTelService(createDefaultOTelConfig()));
	reviewRequests = [];
	reviewReply = async () => ({ type: ChatFetchResponseType.Success, value: 'No findings.' });
	services.define(IEndpointProvider, {
		getChatEndpoint: async () => ({ model: 'teenva-ai', makeChatRequest2: async (options: unknown) => { reviewRequests.push(options); return reviewReply(); } }),
	} as unknown as IEndpointProvider);
	instantiationService = services.createTestingAccessor().get(IInstantiationService);
});

afterEach(() => disposables.dispose());

function loop(request: Partial<ChatRequest> = {}): FinishNudgeLoop {
	return disposables.add(instantiationService.createInstance(FinishNudgeLoop, {
		conversation: new Conversation('session', [new Turn('turn', { type: 'user', message: 'Add the export.' })]),
		toolCallLimit: 10,
		request: { prompt: 'Add the export.', references: [], toolReferences: [], tools: new Map(), id: 'turn', sessionId: 'session', ...request } as unknown as ChatRequest,
	}));
}

it('sends the finish nudge as the next message, after the verify nudge and before the stop hook', async () => {
	const agent = loop();
	agent.verify = ['run the tests'];
	agent.finish = ['Before you finish: 1 todo is still open'];
	await agent.run(undefined, CancellationToken.None);
	// Each note also says that the closing message must answer the user, not the note.
	expect(agent.queries).toEqual(['Add the export.', withFinalAnswer('run the tests'), withFinalAnswer('Before you finish: 1 todo is still open')]);
	expect(agent.notes).toEqual([markLoopNote(withFinalAnswer('run the tests')), markLoopNote(withFinalAnswer('Before you finish: 1 todo is still open'))]);
	expect(hooks.getCallsForHook('Stop')).toHaveLength(1);
	expect(agent.facts.at(-1)).toMatchObject({ prompt: 'Add the export.', requestId: 'turn', assistantTexts: ['answer 1', 'answer 2', 'answer 3'] });
});

it('marks the note of a stop hook, so the server does not read it as the request', async () => {
	hooks.setHookResults('Stop', [{ resultKind: 'success', output: { hookSpecificOutput: { hookEventName: 'Stop', decision: 'block', reason: 'Always run the tests.' } } }]);
	const agent = loop();
	agent.afterRound = () => {
		if (agent.queries.length > 1) {
			hooks.setHookResults('Stop', []);
		}
	};
	await agent.run(undefined, CancellationToken.None);
	expect(agent.notes).toHaveLength(1);
	expect(agent.notes[0]).toContain('Always run the tests.');
	expect(isLoopNote(agent.notes[0])).toBe(true);
});

it('ends after one round when nothing is left to do', async () => {
	const agent = loop();
	await agent.run(undefined, CancellationToken.None);
	expect(agent.queries).toHaveLength(1);
});

it.each([
	['a subagent', { subAgentInvocationId: 'sub' }],
	['Autopilot', { permissionLevel: 'autopilot' }],
])('does not run for %s', async (_name, request) => {
	const agent = loop(request as Partial<ChatRequest>);
	agent.finish = ['Before you finish'];
	await agent.run(undefined, CancellationToken.None);
	expect(agent.facts).toEqual([]);
});

const NO_CALLS: ReviewTools = { definitions: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }], run: async () => { throw new Error('not expected'); } };

it('offers a separate review request with only the given text and the given tools', async () => {
	const agent = loop();
	await agent.run(undefined, CancellationToken.None);
	expect(await agent.facts[0].askReviewer!('rules', 'the diff', NO_CALLS)).toBe('No findings.');
	expect(reviewRequests).toHaveLength(1);
	expect(reviewRequests[0]).toMatchObject({ messages: [{ content: [{ text: 'rules' }] }, { content: [{ text: 'the diff' }] }], customMetadata: { teenvaMode: 'Ask', teenvaRole: 'helper', teenvaTurnId: expect.any(String) } });
	expect(reviewRequests[0]).toMatchObject({ requestOptions: { tools: [{ type: 'function', function: { name: 'read_file' } }] } });
	expect(await agent.facts[0].isIgnored!('/repo/a.ts')).toBe(false);
});

interface ReviewRequest { messages: Array<{ role: number; toolCallId?: string; toolCalls?: unknown[]; content: Array<{ text: string }> }>; requestOptions: { tools?: unknown[] }; finishedCb(text: string, index: number, delta: object): Promise<unknown> }

/** The reviewer asks for a file `rounds` times, then answers. */
function readsThenAnswers(rounds: number): void {
	let count = 0;
	reviewReply = async () => {
		const request = reviewRequests.at(-1) as ReviewRequest;
		if (count++ < rounds && request.requestOptions.tools) {
			await request.finishedCb('', 0, { text: '', copilotToolCalls: [{ id: `c${count}`, name: 'read_file', arguments: '{"path":"user.js"}' }] });
			return { type: ChatFetchResponseType.Success, value: '' };
		}
		return { type: ChatFetchResponseType.Success, value: '[high] user.js:4 pill is not defined.' };
	};
}

it('gives the reviewer the file it asks for and then takes its answer', async () => {
	readsThenAnswers(1);
	const agent = loop();
	await agent.run(undefined, CancellationToken.None);
	const ran: string[] = [];
	const answer = await agent.facts[0].askReviewer!('rules', 'the diff', { ...NO_CALLS, run: async (name, args) => { ran.push(`${name} ${args}`); return '4|pill(role)'; } });
	expect(answer).toBe('[high] user.js:4 pill is not defined.');
	expect(ran).toEqual(['read_file {"path":"user.js"}']);
	const [, , asked, result] = (reviewRequests[1] as ReviewRequest).messages;
	expect(asked.toolCalls).toEqual([{ type: 'function', id: 'c1', function: { name: 'read_file', arguments: '{"path":"user.js"}' } }]);
	expect(result).toMatchObject({ toolCallId: 'c1', content: [{ text: '4|pill(role)' }] });
});

it.each([
	['rounds', 'short', 9],
	['text', 'x'.repeat(50_000), 3],
])('a reviewer that keeps reading is asked to answer after a limited number of %s', async (_name, output, requests) => {
	readsThenAnswers(1000);
	const agent = loop();
	await agent.run(undefined, CancellationToken.None);
	expect(await agent.facts[0].askReviewer!('rules', 'the diff', { ...NO_CALLS, run: async () => output })).toContain('pill is not defined');
	expect(reviewRequests).toHaveLength(requests);
	const last = reviewRequests.at(-1) as ReviewRequest;
	expect(last.requestOptions.tools).toBeUndefined();
	expect(last.messages.at(-1)!.content[0].text).toMatch(/^<loopNote>\nStop reading now/);
});

it.each([
	['was cut off', async () => ({ type: ChatFetchResponseType.Length, truncatedValue: 'x' })],
	['failed', async () => { throw new Error('offline'); }],
])('a review request that %s gives no answer and does not throw', async (_name, reply) => {
	reviewReply = reply;
	const agent = loop();
	await agent.run(undefined, CancellationToken.None);
	expect(await agent.facts[0].askReviewer!('rules', 'the diff', NO_CALLS)).toBeUndefined();
});
