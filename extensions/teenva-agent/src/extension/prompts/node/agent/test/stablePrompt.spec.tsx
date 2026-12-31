/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { Raw } from '@vscode/prompt-tsx';
import { afterAll, beforeAll, beforeEach, expect, suite, test, vi } from 'vitest';
import type { ChatRequest, LanguageModelChat, LanguageModelChatMessage, LanguageModelChatMessage2, LanguageModelChatRequestOptions, LanguageModelResponsePart2 } from 'vscode';

const source = vi.hoisted(() => ({ system: '', retrieved: '', rules: '', backend: '', late: undefined as Promise<string> | undefined, retrievals: 0, queries: [] as (string | undefined)[], roots: [] as unknown[] }));

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			...actual.workspace,
			workspaceFolders: [{ uri: { fsPath: '/work/app' }, name: 'app', index: 0 }],
			getConfiguration: actual.workspace?.getConfiguration?.bind(actual.workspace) ?? (() => ({ get: () => undefined })),
		},
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => key in target ? target[key as string] : (actual as Record<string, unknown>)[key as string],
	});
});

vi.mock('../../../../teenvaAgent/codingAgentContextPrompt', async importOriginal => ({
	...await importOriginal<typeof import('../../../../teenvaAgent/codingAgentContextPrompt')>(),
	teenvaCodingAgentContextText: async (_root: unknown, _mode: unknown, turn?: { query?: string }) => {
		source.queries.push(turn?.query);
		return source.system;
	},
}));
vi.mock('../../../../teenvaAgent/preRetrievalContext', async importOriginal => ({
	...await importOriginal<typeof import('../../../../teenvaAgent/preRetrievalContext')>(),
	teenvaPreRetrievalText: async (root: unknown, _query: unknown, _window: unknown, onLate?: (pending: Promise<string>) => void) => {
		source.roots.push(root);
		source.retrievals++;
		if (source.late) {
			onLate?.(source.late);
		}
		return source.retrieved;
	},
}));
vi.mock('../../../../teenvaAgent/teenvaBackend', async importOriginal => ({
	...await importOriginal<typeof import('../../../../teenvaAgent/teenvaBackend')>(),
	teenvaBackendTurnText: async () => source.backend,
}));
vi.mock('../../../../teenvaAgent/knowledgeSession', async importOriginal => ({
	...await importOriginal<typeof import('../../../../teenvaAgent/knowledgeSession')>(),
	startKnowledgeTurn: async () => ({ system: '## Engineering rules (Teenva Knowledge)\n\nKNOWLEDGE-PROTOCOL' }),
	renderKnowledgeTurn: async () => source.rules,
}));

import { markLoopNote, turnContextIn } from '../../../../../../../../teenva-agent/src/stable-prompt.ts';
import { IChatMLFetcher, IFetchMLOptions } from '../../../../../platform/chat/common/chatMLFetcher';
import { ChatLocation } from '../../../../../platform/chat/common/commonTypes';
import { getTextPart } from '../../../../../platform/chat/common/globalStringUtils';
import { MockChatMLFetcher } from '../../../../../platform/chat/test/common/mockChatMLFetcher';
import { MockEndpoint } from '../../../../../platform/endpoint/test/node/mockEndpoint';
// eslint-disable-next-line local/code-layering -- The test follows the metadata across the provider boundary.
import { ExtensionContributedChatEndpoint } from '../../../../../platform/endpoint/vscode-node/extChatEndpoint';
import { ITestingServicesAccessor } from '../../../../../platform/test/node/services';
import { AsyncIterableObject } from '../../../../../util/vs/base/common/async';
import { CancellationToken } from '../../../../../util/vs/base/common/cancellation';
import { Event } from '../../../../../util/vs/base/common/event';
import { SyncDescriptor } from '../../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { LanguageModelChatToolMode, LanguageModelTextPart, LanguageModelToolResult } from '../../../../../vscodeTypes';
// eslint-disable-next-line local/code-layering -- The test follows the metadata across the provider boundary.
import { IBYOKStorageService } from '../../../../byok/vscode-node/byokStorageService';
// eslint-disable-next-line local/code-layering -- The test follows the metadata across the provider boundary.
import { CustomEndpointBYOKModelProvider } from '../../../../byok/vscode-node/customEndpointProvider';
import { ConversationStore, IConversationStore } from '../../../../conversationStore/node/conversationStore';
import { IIntentService, IntentService } from '../../../../intents/node/intentService';
import { ChatVariablesCollection } from '../../../../prompt/common/chatVariablesCollection';
import { Conversation, RenderedUserMessageMetadata, Turn, TurnStatus } from '../../../../prompt/common/conversation';
import type { IToolCallRound } from '../../../../prompt/common/intents';
import { ToolCallRound } from '../../../../prompt/common/toolCallRound';
import { createCodingAgentTurn } from '../../../../teenvaAgent/codingAgentLoopPolicy';
import { PreRetrievalCache } from '../../../../teenvaAgent/preRetrieval';
import { attachStablePrompt, StablePrompt } from '../../../../teenvaAgent/stablePrompt';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { TestChatRequest } from '../../../../test/node/testHelpers';
import { ToolName } from '../../../../tools/common/toolNames';
import { PromptRenderer } from '../../base/promptRenderer';
import { AgentPrompt } from '../agentPrompt';
import { PromptRegistry } from '../promptRegistry';

class CapturingFetcher implements IChatMLFetcher {
	declare readonly _serviceBrand: undefined;
	readonly onDidMakeChatMLRequest = Event.None;
	readonly requests: IFetchMLOptions[] = [];
	private readonly delegate = new MockChatMLFetcher();

	fetchOne(options: IFetchMLOptions) {
		this.requests.push(options);
		return this.delegate.fetchOne();
	}

	fetchMany() {
		return this.delegate.fetchMany();
	}
}

const textOf = (message: Raw.ChatMessage) => getTextPart(message.content);
const systemOf = (messages: readonly Raw.ChatMessage[]) => messages.filter(message => message.role === Raw.ChatRole.System).map(textOf).join('\n');
const lastUser = (messages: readonly Raw.ChatMessage[]) => messages.filter(message => message.role === Raw.ChatRole.User).at(-1)!;

suite('Stable agent prompt', () => {
	let accessor: ITestingServicesAccessor;
	let instantiation: IInstantiationService;
	let endpoint: MockEndpoint;
	let fetcher: CapturingFetcher;
	let logs: string[];
	let session = 0;

	beforeAll(async () => {
		const services = createExtensionUnitTestingServices();
		services.define(IConversationStore, new SyncDescriptor(ConversationStore));
		services.define(IIntentService, new SyncDescriptor(IntentService));
		fetcher = new CapturingFetcher();
		services.define(IChatMLFetcher, fetcher);
		accessor = services.createTestingAccessor();
		instantiation = accessor.get(IInstantiationService);
		endpoint = instantiation.createInstance(MockEndpoint, 'teenva-ai');
		await endpoint.acquireTokenizer().tokenLength('warmup');
	});

	afterAll(() => accessor.dispose());

	beforeEach(() => {
		Object.assign(source, {
			system: '# Rules\n\nUse tabs.',
			retrieved: '# Relevant code (retrieved from the index)\n\n```ts\n  const found = RETRIEVED;\n```',
			rules: 'Rules that apply to this task (Teenva Knowledge):\n- TASK-RULE',
			backend: '# Requirements the server extracted\n\n- REQUIREMENT\n\n# Unfinished plan from a previous session\n\n- RESUME-STEP',
			late: undefined,
			retrievals: 0,
			queries: [],
			roots: [],
		});
		logs = [];
		session++;
	});

	function open(prompt: string, history: Turn[] = [], stable = true) {
		const request: ChatRequest = new TestChatRequest(prompt);
		const turn = Turn.fromRequest(`turn-${session}-${history.length}`, request);
		const conversation = new Conversation(`stable-${session}`, [...history, turn]);
		const state = new StablePrompt('main', conversation.sessionId, prompt, line => logs.push(line));
		if (stable) {
			attachStablePrompt(turn, state);
		}
		return { request, turn, conversation, history, state };
	}

	type Opened = ReturnType<typeof open>;

	const results: Record<string, LanguageModelToolResult> = {};
	const round = (id: string, output: string): IToolCallRound => {
		results[id] = new LanguageModelToolResult([new LanguageModelTextPart(output)]);
		return ToolCallRound.create({ response: '', toolInputRetry: 0, modelId: endpoint.model, toolCalls: [{ id, name: ToolName.ReadFile, arguments: '{"filePath":"/a.ts"}' }] });
	};

	async function render(opened: Opened, rounds: IToolCallRound[] = [], nudge?: string): Promise<Raw.ChatMessage[]> {
		const { messages } = await PromptRenderer.create(instantiation, endpoint, AgentPrompt, {
			priority: 1,
			endpoint,
			location: ChatLocation.Agent,
			enableSummarization: false,
			enableCacheBreakpoints: false,
			customizations: await PromptRegistry.resolveAllCustomizations(instantiation, endpoint),
			promptContext: {
				request: opened.request,
				query: nudge ?? opened.request.prompt,
				isContinuation: !!nudge,
				hasStopHookQuery: !!nudge,
				chatVariables: new ChatVariablesCollection([]),
				conversation: opened.conversation,
				history: opened.history,
				toolCallRounds: rounds,
				toolCallResults: results,
				tools: { availableTools: [], toolReferences: [], toolInvocationToken: opened.request.toolInvocationToken },
			},
		}).render();
		const last = messages.at(-1);
		if (last?.role === Raw.ChatRole.User && !opened.turn.getMetadata(RenderedUserMessageMetadata)) {
			opened.turn.setMetadata(new RenderedUserMessageMetadata(last.content));
		}
		return messages;
	}

	test('per-turn text stands before the request and outside the system prompt', async () => {
		const opened = open('Add an export button');
		const messages = await render(opened);
		expect(opened.state.active).toBe(true);
		const system = systemOf(messages);
		expect(system).toContain('KNOWLEDGE-PROTOCOL');
		const user = textOf(lastUser(messages));
		for (const part of ['RETRIEVED', 'TASK-RULE', 'REQUIREMENT', 'RESUME-STEP']) {
			expect(system).not.toContain(part);
			expect(turnContextIn(user)).toContain(part);
		}
		expect(user.indexOf('</turnContext>')).toBeLessThan(user.indexOf('<userRequest>'));
		expect(turnContextIn(user)).toBe(opened.state.context.body);
		expect(source.roots[0]).toBe('/work/app');
	});

	test('without the stable state the prompt is built as before', async () => {
		const messages = await render(open('Add an export button', [], false));
		expect(systemOf(messages)).toContain('RETRIEVED');
		expect(textOf(lastUser(messages))).not.toContain('turnContext');
	});

	test('the block is built once per turn and an earlier block stays in the history', async () => {
		const first = open('Add an export button');
		const before = await render(first);
		source.retrieved = 'OTHER-CODE';
		const again = await render(first, [round('once', 'contents')]);
		expect(source.retrievals).toBe(1);
		expect(textOf(lastUser(again))).toBe(textOf(lastUser(before)));

		first.turn.setResponse(TurnStatus.Success, undefined, undefined, { metadata: { renderedUserMessage: lastUser(before).content, toolCallRounds: [ToolCallRound.create({ response: 'Added.', toolCalls: [], toolInputRetry: 0, modelId: endpoint.model })] } });
		const next = await render(open('Now add an import button', [first.turn]));
		expect(systemOf(next)).toBe(systemOf(before));
		const blocks = next.filter(message => message.role === Raw.ChatRole.User).map(message => turnContextIn(textOf(message))).filter(Boolean);
		expect(blocks).toHaveLength(2);
		expect(blocks[0]).toContain('RETRIEVED');
		expect(blocks[1]).toContain('OTHER-CODE');
	});

	test('a resumed turn takes over the block it had', async () => {
		const opened = open('Add an export button');
		await render(opened);
		const resumed = new StablePrompt('main', opened.conversation.sessionId, opened.request.prompt, () => { });
		attachStablePrompt(opened.turn, resumed);
		await render(opened, [round('resumed', 'contents')]);
		expect(source.retrievals).toBe(1);
		expect(resumed.context.body).toBe(opened.state.context.body);
	});

	test('a multi-step turn keeps its prompt cached and delivers late text and loop notes', async () => {
		let arrive: (text: string) => void = () => { };
		source.retrieved = '';
		source.late = new Promise(resolve => { arrive = resolve; });
		const opened = open('Add an export button');
		const agent = createCodingAgentTurn(opened.conversation.sessionId, undefined, line => logs.push(line));
		agent.setTurnPrompt(opened.request.prompt, false);
		agent.useStablePrompt(opened.state);
		const tools = [{ name: ToolName.ReadFile, definition: '{}' }];
		const send = async (rounds: IToolCallRound[], nudge?: string) => {
			const rendered = await render(opened, rounds, nudge);
			const sent = await agent.compactIfNeeded(rendered, endpoint, ChatLocation.Agent, CancellationToken.None) ?? rendered;
			opened.state.record(sent, tools);
			return sent;
		};
		const rounds: IToolCallRound[] = [];
		const first = await send(rounds);
		rounds.push(round('s1', 'one'));
		await send(rounds);
		arrive('LATE-CODE');
		await Promise.resolve();
		await Promise.resolve();
		source.system = '# Rules\n\nUse spaces.';
		rounds.push(round('s2', 'two'));
		const third = await send(rounds);
		expect(systemOf(third)).toBe(systemOf(first));
		expect(textOf(third.at(-1)!)).toMatch(/Use spaces[\s\S]*LATE-CODE/);
		rounds.push(round('s3', 'three'));
		await send(rounds);
		rounds.push({ ...ToolCallRound.create({ response: '', toolCalls: [], toolInputRetry: 0, modelId: endpoint.model }), hookContext: markLoopNote('Answer the user now.') });
		const nudged = await send(rounds, 'Answer the user now.');
		expect(textOf(nudged.at(-1)!)).toBe(markLoopNote('Answer the user now.'));
		expect(source.queries.at(-1)).toBe('Add an export button');
		rounds.push(round('s4', 'four'));
		await send(rounds);
		agent.release();
		const cache = logs.filter(line => line.startsWith('[PromptCache]')).map(line => line.split(' cache=')[1]);
		expect(cache).toEqual(['first', 'hit', 'hit', 'hit', 'hit', 'hit']);
	});

	test('a computation that was too slow is handed over for later', async () => {
		const cache = new PreRetrievalCache();
		let finish: (text: string) => void = () => { };
		const late: Promise<string>[] = [];
		expect(await cache.get('slow', () => new Promise(resolve => { finish = resolve; }), 1, pending => late.push(pending))).toBe('');
		expect(await cache.get('fast', async () => 'now', 1_000, pending => late.push(pending))).toBe('now');
		finish('later');
		expect(await Promise.all(late)).toEqual(['later']);
	});

	test('the turn id and role reach the request body through the model provider', async () => {
		const storage: IBYOKStorageService = {
			getAPIKey: async () => undefined,
			storeAPIKey: async () => undefined,
			deleteAPIKey: async () => undefined,
			getStoredModelConfigs: async () => ({}),
			saveModelConfig: async () => undefined,
			removeModelConfig: async () => undefined,
		};
		const provider = instantiation.createInstance(CustomEndpointBYOKModelProvider, storage);
		const [model] = await provider.provideLanguageModelChatInformation({ silent: true, configuration: { models: [{
			id: 'teenva-ai', name: 'Teenva', url: 'https://example.invalid', apiType: 'chat-completions',
			maxInputTokens: 32000, maxOutputTokens: 8192, toolCalling: true, vision: false, thinking: false,
		}] } }, CancellationToken.None);
		const languageModel: LanguageModelChat = {
			id: model.id, name: model.name, vendor: 'customendpoint', family: model.family, version: model.version,
			maxInputTokens: model.maxInputTokens,
			capabilities: { supportsToolCalling: true, supportsImageToText: false },
			countTokens: (text, token) => provider.provideTokenCount(model, text, token ?? CancellationToken.None),
			sendRequest: async (messages: readonly (LanguageModelChatMessage | LanguageModelChatMessage2)[], options?: LanguageModelChatRequestOptions, token?: CancellationToken) => {
				const parts: LanguageModelResponsePart2[] = [];
				await provider.provideLanguageModelChatResponse(model, [...messages], {
					requestInitiator: 'core', tools: options?.tools ?? [], toolMode: LanguageModelChatToolMode.Auto, modelOptions: options?.modelOptions,
				}, { report: part => parts.push(part) }, token ?? CancellationToken.None);
				return { stream: AsyncIterableObject.fromArray(parts), text: AsyncIterableObject.fromArray(['answer']) };
			},
		};
		const provided = instantiation.createInstance(ExtensionContributedChatEndpoint, languageModel);
		const body = async (customMetadata?: Record<string, string | number | boolean | undefined>, debugName = 'agent', interactionTypeOverride?: 'conversation-compaction') => {
			await provided.makeChatRequest2({
				debugName, location: ChatLocation.Agent, finishedCb: undefined, customMetadata, interactionTypeOverride,
				messages: [{ role: Raw.ChatRole.User, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text: 'Hello' }] }],
			}, CancellationToken.None);
			const sent = fetcher.requests.at(-1)!;
			return sent.endpoint.createRequestBody({ ...sent, requestId: 'r', postOptions: sent.requestOptions });
		};
		const state = new StablePrompt('subagent', 'session', 'Look around', () => { });
		expect((await body({ teenvaMode: 'Agent', teenvaPermission: 'autopilot', teenvaStepReasoning: 'off', ...state.metadata })).metadata).toMatchObject({ turn_id: state.turn.id, coder_role: 'subagent', mode: 'agent', autopilot: '1' });
		expect((await body()).metadata).toMatchObject({ turn_id: expect.any(String), coder_role: 'helper' });
		const compacted = await body({ teenvaMode: 'Agent', ...state.metadata }, 'summarize', 'conversation-compaction');
		expect(compacted.metadata).toMatchObject({ task: 'context_compaction', coder_role: 'helper' });
		expect((await body({ teenvaFallbackModel: 'teenva-fallback', ...state.metadata })).model).toBe('teenva-fallback');
	});
});
