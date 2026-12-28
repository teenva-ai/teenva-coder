/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../environment/common/environment.js';
import { IInstantiationService } from '../../../../instantiation/common/instantiation.js';
import { NullLogService } from '../../../../log/common/log.js';
import { AgentSession, type AgentSignal, type IActiveClient } from '../../../common/agent.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmStreamDelta } from '../../../common/agentHostByokLm.js';
import { IAgentHostCheckpointService } from '../../../common/agentHostCheckpointService.js';
import { IAgentHostGitService } from '../../../common/agentHostGitService.js';
import { getClientMcpToolName } from '../../../common/clientMcpToolName.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { buildDefaultChatUri, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputResponseKind, CustomizationType, MessageKind, PendingMessageKind, ResponsePartKind, ToolCallStatus, ToolResultContentType, TurnState, type ClientPluginCustomization } from '../../../common/state/sessionState.js';
import type { IAgentConfigurationService } from '../../../node/agentConfigurationService.js';
import type { IByokLmBridgeRegistry } from '../../../node/byokLmBridgeRegistry.js';
import { TeenvaAgent } from '../../../node/teenva/teenvaAgent.js';
import { TeenvaCustomizations } from '../../../node/teenva/teenvaCustomizations.js';
import type { ITeenvaChatCustomizations, ITeenvaCustomizationRequest } from '../../../node/teenva/teenvaFeatures.js';
import { fromBridgeResult, toInputItems } from '../../../node/teenva/teenvaModel.js';
import type { ITeenvaCommandOutput, ITeenvaDiskHost, ITeenvaModelRequest, ITeenvaRunOptions, ITeenvaRunResult, ITeenvaRuntime } from '../../../node/teenva/teenvaRuntime.js';
import { TeenvaTerminals } from '../../../node/teenva/teenvaTerminals.js';
import { pickClientTools } from '../../../node/teenva/teenvaTools.js';

type Script = (options: ITeenvaRunOptions) => Promise<Partial<ITeenvaRunResult>>;

class FakeModelError extends Error {
	constructor(message: string, readonly kind: string) {
		super(message);
	}
}

/** The agent loop with a script instead of a model. */
function fakeRuntime(script: Script): ITeenvaRuntime {
	return {
		runAgent: async options => {
			const result = await script(options);
			return { stopReason: 'finish', messages: [...options.initialMessages, { role: 'user', content: options.userMessage }, { role: 'assistant', content: result.finalText ?? '' }], ...result };
		},
		loadKnowledge: async () => { },
		needsBrowserTools: text => /page/.test(text),
		teenvaProfile: profile => profile,
		DiskHost: class {
			constructor(readonly workspaceRoot: string) { }
			async readFile(path: string) { return readFileSync(path, 'utf8'); }
			async writeFile(path: string, content: string) { writeFileSync(path, content); }
			async deleteFile(path: string) { rmSync(path, { force: true }); }
			stopCommands() { }
			browser = true;
		},
		SteerQueue: class {
			enqueue() { }
			drain(): string | undefined { return undefined; }
		},
		ModelError: FakeModelError,
	};
}

suite('TeenvaAgent', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = AgentSession.uri('teenva', 'one');
	const chat = URI.parse(buildDefaultChatUri(session));

	let folder: string;
	let mode: string;
	let answer: (request: IByokLmChatRequest) => IByokLmChatResult | Promise<IByokLmChatResult>;
	let customizations: ITeenvaChatCustomizations;

	setup(() => {
		folder = mkdtempSync(join(tmpdir(), 'teenva-agent-'));
		mode = 'interactive';
		answer = () => ({ output: [] });
		customizations = { skills: [], invokedSkills: [], rules: [], globRules: [], customAgent: undefined, problems: [] };
	});

	teardown(() => rmSync(folder, { recursive: true, force: true }));

	function create(runtime: ITeenvaRuntime, disposables: Pick<DisposableStore, 'add'> = store) {
		const deltas = disposables.add(new Emitter<IByokLmStreamDelta>());
		const requests: IByokLmChatRequest[] = [];
		const tokens: CancellationToken[] = [];
		const asking: (string | undefined)[] = [];
		const connection: IByokLmBridgeConnection = {
			chat: async (request, token) => {
				requests.push(request);
				tokens.push(token);
				const result = await answer(request);
				for (const item of result.output) {
					if (item.type === 'message') {
						deltas.fire({ kind: 'text', delta: item.content[0].text, requestId: request.requestId! });
					}
				}
				return result;
			},
			onDidChangeModels: Event.None,
			onDidDelta: deltas.event,
		};
		const bridges = {
			getModels: () => [
				{ vendor: 'other', id: 'small' },
				{ vendor: 'customendpoint', id: 'teenva-ai', name: 'Teenva AI', modelIdentifier: 'customendpoint/Teenva AI/teenva-ai', supportsVision: true, maxPromptTokens: 1000 },
			],
			getServingConnection: (clientId?: string) => { asking.push(clientId); return connection; },
			whenModelAvailable: async () => true,
			onDidChangeModels: () => ({ dispose() { } }),
		} as Partial<IByokLmBridgeRegistry> as IByokLmBridgeRegistry;
		const configuration = {
			getChatEffectiveValue: () => mode,
			updateChatConfig: (_target: unknown, patch: Record<string, unknown>) => { mode = String(patch['mode']); },
		} as unknown as IAgentConfigurationService;
		const edits: string[] = [];
		const asked: ITeenvaCustomizationRequest[] = [];
		const instantiation = {
			createInstance: (type: unknown) => type === TeenvaCustomizations ? {
				onDidChange: Event.None,
				resolve: async (request: ITeenvaCustomizationRequest) => { asked.push(request); return customizations; },
				list: async (_chat: URI, clients: readonly IActiveClient[]) => clients.flatMap(client => client.customizations),
				dispose() { },
			} : type === TeenvaTerminals ? {
				handle: (event: ITeenvaCommandOutput) => event.phase === 'data' ? undefined : { type: ToolResultContentType.Terminal, resource: `term:/${event.commandId}`, title: event.command, ...(event.phase === 'end' ? { result: { exitCode: event.exitCode } } : {}) },
				restore() { },
				dispose() { },
			} : {
				trackEditStart: async (path: string) => { edits.push(`before ${path}`); },
				completeEdit: async (path: string) => { edits.push(`after ${path}`); },
				takeCompletedEdit: async (_turn: string, _call: string, path: string) => ({ type: ToolResultContentType.FileEdit, after: { uri: path } }),
				dispose() { },
			},
		} as unknown as IInstantiationService;
		const agent = disposables.add(new TeenvaAgent(
			{ load: async () => runtime },
			{ userDataPath: join(folder, 'data'), userHome: URI.file(folder) } as INativeEnvironmentService,
			instantiation,
			bridges,
			configuration,
			{ getRepositoryRoot: async () => undefined } as Partial<IAgentHostGitService> as IAgentHostGitService,
			{ captureBaselineCheckpoint: async () => { } } as Partial<IAgentHostCheckpointService> as IAgentHostCheckpointService,
			new NullLogService(),
		));
		const signals: AgentSignal[] = [];
		disposables.add(agent.onDidChatProgress(signal => signals.push(signal)));
		return { agent, signals, edits, requests, asked, tokens, asking };
	}

	function actions(signals: readonly AgentSignal[]) {
		return signals.map(signal => signal.kind === 'action' ? signal.action.type as string : signal.kind);
	}

	async function start(agent: TeenvaAgent, context: URI = session) {
		return agent.chats.createChat(chat, context, { workingDirectories: [URI.file(folder)] });
	}

	test('lists the main model first and needs no account', () => {
		const { agent } = create(fakeRuntime(async () => ({})));
		assert.deepStrictEqual(agent.models.get().map(model => model.id), ['customendpoint/Teenva AI/teenva-ai', 'other/small']);
		assert.deepStrictEqual(agent.getProtectedResources(), []);
	});

	test('streams text, shows tool calls with their file changes and saves the chat', async () => {
		const file = join(folder, 'a.txt');
		const { agent, signals, edits } = create(fakeRuntime(async options => {
			options.onAssistantDelta('Hel');
			options.onAssistantDelta('lo');
			options.onTool({ id: 't1', name: 'edit', input: { path: 'a.txt' }, phase: 'start' });
			await options.host.writeFile(file, 'new');
			options.onTool({ id: 't1', name: 'edit', input: { path: 'a.txt' }, phase: 'end', success: true, output: 'ok' });
			return { finalText: 'Done.' };
		}));
		const created = await start(agent);
		await agent.chats.sendMessage(chat, 'change it', [URI.file(folder)], undefined, 'turn-1', undefined, session);

		assert.deepStrictEqual(actions(signals), [
			ActionType.ChatResponsePart, ActionType.ChatDelta, ActionType.ChatToolCallStart, ActionType.ChatToolCallReady, ActionType.ChatToolCallComplete, ActionType.ChatResponsePart, ActionType.ChatTurnComplete,
		]);
		assert.deepStrictEqual(edits, [`before ${file}`, `after ${file}`]);
		const [turn] = await agent.chats.getMessages(chat, session);
		assert.strictEqual(turn.state, TurnState.Complete);
		assert.deepStrictEqual(turn.responseParts.map(part => part.kind), [ResponsePartKind.Markdown, ResponsePartKind.ToolCall, ResponsePartKind.Markdown]);
		const tool = turn.responseParts[1];
		assert.ok(tool.kind === ResponsePartKind.ToolCall && tool.toolCall.status === ToolCallStatus.Completed);
		assert.deepStrictEqual(tool.toolCall.content?.map(item => item.type), [ToolResultContentType.FileEdit, ToolResultContentType.Text]);

		// A new process finds the chat again.
		const later = create(fakeRuntime(async options => ({ finalText: String(options.initialMessages.length) }))).agent;
		assert.strictEqual(await later.getChatMetadata(chat, session), undefined);
		assert.strictEqual((await later.getChatMetadata(chat, session, created?.providerData))?.summary, 'change it');
		await later.materializeChat(chat, session, created?.providerData);
		assert.strictEqual((await later.chats.getMessages(chat, session)).length, 1);
		await later.chats.sendMessage(chat, 'next', undefined, undefined, 'turn-2', undefined, session);
		const [, second] = await later.chats.getMessages(chat, session);
		assert.ok(second.responseParts[0].kind === ResponsePartKind.Markdown && second.responseParts[0].content === '2');

		await later.truncateChat(chat, 'turn-1');
		assert.deepStrictEqual((await later.chats.getMessages(chat, session)).map(item => item.id), ['turn-1']);
	});

	test('asks before a command and passes the answer on', async () => {
		const answers: boolean[] = [];
		const { agent, signals } = create(fakeRuntime(async options => {
			for (const id of ['yes', 'no']) {
				options.onTool({ id, name: 'run_terminal', input: { command: 'rm x' }, phase: 'start' });
				answers.push(await options.approve('run rm x'));
				options.onTool({ id, name: 'run_terminal', input: { command: 'rm x' }, phase: 'end', success: answers.at(-1), output: '' });
			}
			return {};
		}));
		store.add(agent.onDidChatProgress(signal => {
			if (signal.kind === 'pending_confirmation') {
				assert.strictEqual(signal.shellCommand, 'rm x');
				queueMicrotask(() => agent.respondToPermissionRequest(signal.state.toolCallId, signal.state.toolCallId === 'yes'));
			}
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'clean', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		assert.deepStrictEqual(answers, [true, false]);
		assert.strictEqual(actions(signals).filter(type => type === ActionType.ChatToolCallComplete).length, 1);
		const [turn] = await agent.chats.getMessages(chat, session);
		assert.deepStrictEqual(turn.responseParts.map(part => part.kind === ResponsePartKind.ToolCall && part.toolCall.status), [ToolCallStatus.Completed, ToolCallStatus.Cancelled]);
	});

	test('uses the browser of the window for work on a page', async () => {
		let offered: string[] = [];
		let result: unknown;
		const { agent, signals } = create(fakeRuntime(async options => {
			offered = (await options.host.listMcpTools!()).map(tool => tool.name);
			assert.strictEqual(options.host.browser, undefined);
			options.onTool({ id: 'b1', name: 'openBrowserPage', input: { url: 'x' }, phase: 'start' });
			result = await options.host.callMcpTool!('openBrowserPage', { url: 'x' });
			options.onTool({ id: 'b1', name: 'openBrowserPage', input: { url: 'x' }, phase: 'end', success: true, output: 'opened' });
			return {};
		}));
		store.add(agent.onDidChatProgress(signal => {
			if (signal.kind === 'pending_confirmation') {
				assert.strictEqual(signal.state.confirmationTitle, undefined);
				agent.onClientToolCallComplete(chat, signal.state.toolCallId, { success: true, pastTenseMessage: '', content: [{ type: ToolResultContentType.Text, text: 'opened' }] });
			}
		}));
		await start(agent);
		agent.getOrCreateActiveClient(chat, session, { clientId: 'window' }).tools = [{ name: 'openBrowserPage' }, { name: 'setChatBackground' }];
		await agent.chats.sendMessage(chat, 'fix the page', [URI.file(folder)], undefined, 'turn-1', 'window', session);
		assert.deepStrictEqual(offered, ['openBrowserPage']);
		assert.deepStrictEqual(result, { output: 'opened' });
		assert.ok(!actions(signals).includes(ActionType.ChatToolCallComplete), 'the window reports the end of its own tool');
	});

	test('stop ends the model request and asks the window that sent the message', async () => {
		const started = new DeferredPromise<void>();
		answer = () => { void started.complete(); return new Promise(() => { }); };
		const { agent, tokens, asking } = create(fakeRuntime(async options => {
			const stop = new AbortController();
			const reply = options.model.complete({ system: '', messages: [], tools: [], modelId: 'teenva-ai', profile: 'parent', signal: stop.signal } as unknown as ITeenvaModelRequest);
			await started.p;
			assert.strictEqual(tokens[0].isCancellationRequested, false);
			stop.abort();
			await assert.rejects(reply, /cancelled/);
			return { stopReason: 'aborted' };
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'go', [URI.file(folder)], undefined, 'turn-1', 'window', session);
		assert.strictEqual(tokens[0].isCancellationRequested, true);
		assert.deepStrictEqual(asking, ['window']);
	});

	test('a lost window is reported as a model error', async () => {
		answer = () => Promise.reject(new Error('its network connection was lost'));
		const { agent } = create(fakeRuntime(async options => {
			await assert.rejects(options.model.complete({ system: '', messages: [], tools: [], modelId: 'teenva-ai', profile: 'parent' } as unknown as ITeenvaModelRequest), FakeModelError);
			return {};
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'go', [URI.file(folder)], undefined, 'turn-1', undefined, session);
	});

	test('shows the output of a command while it runs, also when it ends after its call', async () => {
		let host: ITeenvaDiskHost | undefined;
		const { agent, signals } = create(fakeRuntime(async options => {
			host = options.host;
			options.onTool({ id: 't1', name: 'run_terminal', input: { command: 'npm start' }, phase: 'start' });
			options.host.onCommandOutput!({ commandId: 'c1', toolCallId: 't1', command: 'npm start', phase: 'start', background: true });
			options.host.onCommandOutput!({ commandId: 'c1', toolCallId: 't1', command: 'npm start', phase: 'data', text: 'up' });
			options.onTool({ id: 't1', name: 'run_terminal', input: { command: 'npm start' }, phase: 'end', success: true, output: 'started' });
			return {};
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'start it', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		assert.strictEqual(actions(signals).filter(type => type === ActionType.ChatToolCallContentChanged).length, 1);
		host!.onCommandOutput!({ commandId: 'c1', toolCallId: 't1', command: 'npm start', phase: 'end', exitCode: 3 });
		const [turn] = await agent.chats.getMessages(chat, session);
		const part = turn.responseParts[0];
		assert.ok(part.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.Completed);
		assert.deepStrictEqual(part.toolCall.content?.map(item => item.type), [ToolResultContentType.Terminal, ToolResultContentType.Text]);
		assert.deepStrictEqual((part.toolCall.content![0] as { result?: unknown }).result, { exitCode: 3 });
	});

	test('MCP tools follow the mode, and a tool that is not offered is refused', async () => {
		const readName = getClientMcpToolName({ collectionId: 'c', definitionId: 'd', serverLabel: 'Notes', toolName: 'read' });
		const writeName = getClientMcpToolName({ collectionId: 'c', definitionId: 'd', serverLabel: 'Notes', toolName: 'write' });
		const offered: unknown[] = [];
		const { agent } = create(fakeRuntime(async options => {
			offered.push((await options.host.listMcpTools!()).map(tool => [tool.name, tool.readOnly]));
			if (options.mode === 'plan') {
				await assert.rejects(options.host.callMcpTool!(writeName, {}), /not available/);
			}
			return {};
		}));
		await start(agent);
		agent.getOrCreateActiveClient(chat, session, { clientId: 'window' }).tools = [{ name: readName, annotations: { readOnlyHint: true } }, { name: writeName }];
		await agent.chats.sendMessage(chat, 'one', [URI.file(folder)], undefined, 'turn-1', 'window', session);
		mode = 'plan';
		await agent.chats.sendMessage(chat, 'two', [URI.file(folder)], undefined, 'turn-2', 'window', session);
		assert.deepStrictEqual(offered, [[[readName, true], [writeName, false]], [[readName, true]]]);
	});

	test('a denied tool of the window does not leave the agent waiting', async () => {
		let error = '';
		const { agent } = create(fakeRuntime(async options => {
			options.onTool({ id: 'b1', name: 'openBrowserPage', input: {}, phase: 'start' });
			await options.host.callMcpTool!('openBrowserPage', {}).catch(e => { error = e.message; });
			options.onTool({ id: 'b1', name: 'openBrowserPage', input: {}, phase: 'end', success: false, output: error });
			return {};
		}));
		store.add(agent.onDidChatProgress(signal => {
			if (signal.kind === 'pending_confirmation') {
				agent.respondToPermissionRequest(signal.state.toolCallId, false);
			}
		}));
		await start(agent);
		agent.getOrCreateActiveClient(chat, session, { clientId: 'window' }).tools = [{ name: 'openBrowserPage' }];
		await agent.chats.sendMessage(chat, 'fix the page', [URI.file(folder)], undefined, 'turn-1', 'window', session);
		assert.match(error, /did not allow/);
	});

	test('passes skills, rules and the chosen agent on, and the window sees changes', async () => {
		customizations = { skills: [{ name: 'ship', description: '', body: 'x' }], invokedSkills: ['ship'], rules: ['be kind'], globRules: [], customAgent: { name: 'Tester', instructions: 'test' }, problems: ['One file is too large.'] };
		let seen: ITeenvaRunOptions | undefined;
		const { agent, asked } = create(fakeRuntime(async options => { seen = options; return {}; }));
		await start(agent);
		let changes = 0;
		store.add(agent.onDidCustomizationsChange(() => changes++));
		agent.getOrCreateActiveClient(chat, session, { clientId: 'other' });
		const client = agent.getOrCreateActiveClient(chat, session, { clientId: 'window' });
		const plugin = { type: CustomizationType.Plugin, id: 'p', uri: 'file:///p', name: 'p' } as unknown as ClientPluginCustomization;
		client.customizations = [plugin];
		client.customizations = [{ ...plugin }];
		assert.strictEqual(changes, 1);
		assert.strictEqual((await agent.getChatCustomizations(chat)).length, 1);
		await agent.chats.changeAgent(chat, { uri: 'file:///p/tester.md' }, session);
		await agent.chats.sendMessage(chat, '/ship it', [URI.file(folder)], undefined, 'turn-1', 'window', session);
		assert.deepStrictEqual([asked[0].agent?.uri, asked[0].clients.map(item => item.clientId)], ['file:///p/tester.md', ['window', 'other']]);
		assert.strictEqual(seen?.customAgent?.name, 'Tester');
		assert.ok(seen?.rules?.includes('be kind'));
		assert.match(seen!.userMessage!, /load_skill: ship/);
		const [turn] = await agent.chats.getMessages(chat, session);
		assert.ok(turn.responseParts[0].kind === ResponsePartKind.Markdown && turn.responseParts[0].content.includes('too large'));
	});

	test('reviews the plan and then builds it', async () => {
		const modes: string[] = [];
		mode = 'plan';
		const { agent } = create(fakeRuntime(async options => {
			modes.push(options.mode);
			return options.mode === 'plan' ? { stopReason: 'plan', finalText: '1. Do it' } : { finalText: 'Built.' };
		}));
		store.add(agent.onDidChatProgress(signal => {
			if (signal.kind === 'action' && signal.action.type === ActionType.ChatInputRequested) {
				const { id, questions } = signal.action.request;
				queueMicrotask(() => agent.respondToUserInputRequest(id, ChatInputResponseKind.Accept, {
					[questions![0].id]: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value: 'autopilot' } },
				}));
			}
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'plan it', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		assert.deepStrictEqual(modes, ['plan', 'agent']);
		assert.strictEqual(mode, 'autopilot');
	});

	test('passes answers to questions, and answers itself in autopilot', async () => {
		const replies: string[] = [];
		const { agent } = create(fakeRuntime(async options => {
			replies.push(await options.askUser([{ id: 'q', prompt: 'Which?', options: ['A', 'B'] }]));
			return {};
		}));
		store.add(agent.onDidChatProgress(signal => {
			if (signal.kind === 'action' && signal.action.type === ActionType.ChatInputRequested) {
				agent.respondToUserInputRequest(signal.action.request.id, ChatInputResponseKind.Accept, { q: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value: 'B' } } });
			}
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'one', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		mode = 'autopilot';
		await agent.chats.sendMessage(chat, 'two', [URI.file(folder)], undefined, 'turn-2', undefined, session);
		assert.strictEqual(replies[0], 'Which?\nAnswer: B');
		assert.match(replies[1], /Decide yourself/);
	});

	test('stop ends an open question, and a message sent meanwhile gets its own turn', async () => {
		const { agent, signals } = create(fakeRuntime(async options => {
			if (options.userMessage === 'steer me') {
				const taken = agent.sendSteeringMessage(chat, { id: 'p1', kind: PendingMessageKind.Steering, message: { text: 'also this', origin: { kind: MessageKind.User } } });
				const next = options.steer.drain();
				assert.strictEqual(await taken, true);
				return { finalText: next };
			}
			const approved = options.approve('run rm x');
			await agent.chats.abort(chat, session);
			assert.strictEqual(await approved, false);
			assert.strictEqual(options.aborted(), true);
			return { stopReason: 'aborted' };
		}));
		await start(agent);
		await agent.chats.sendMessage(chat, 'steer me', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		await agent.chats.sendMessage(chat, 'stop me', [URI.file(folder)], undefined, 'turn-2', undefined, session);
		const turns = await agent.chats.getMessages(chat, session);
		assert.deepStrictEqual(turns.map(turn => [turn.message.text, turn.state]), [['steer me', TurnState.Complete], ['also this', TurnState.Complete], ['stop me', TurnState.Cancelled]]);
		assert.strictEqual(actions(signals).filter(type => type === ActionType.ChatTurnComplete).length, 2);
	});

	test('shows an error of the run', async () => {
		const { agent, signals } = create(fakeRuntime(async () => ({ stopReason: 'auth', stopDetail: 'bad key' })));
		await start(agent);
		await agent.chats.sendMessage(chat, 'go', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		assert.strictEqual(actions(signals).at(-1), ActionType.ChatError);
	});

	test('translates messages for the bridge and back', () => {
		assert.deepStrictEqual(toInputItems({ role: 'assistant', content: 'hi', reasoning: 'why', toolCalls: [{ id: 'c', name: 'search', input: { query: 'x' } }] }).map(item => item.type), ['reasoning', 'message', 'function_call']);
		assert.deepStrictEqual(toInputItems({ role: 'tool', content: 'found', toolCallId: 'c' }), [{ type: 'function_call_output', callId: 'c', output: 'found' }]);
		assert.deepStrictEqual(fromBridgeResult({ output: [{ type: 'function_call', callId: 'c', name: 'search', argumentsJson: '{"query":"x"}' }], usage: { inputTokens: 5 } }).toolCalls, [{ id: 'c', name: 'search', input: { query: 'x' } }]);
	});

	test('offers automation tools only when the chat is about them', () => {
		const tools = [{ name: 'runTests' }, { name: 'listAutomations' }];
		assert.deepStrictEqual(pickClientTools(tools, ['fix the bug'], () => false).map(tool => tool.name), ['runTests']);
		assert.deepStrictEqual(pickClientTools(tools, ['run this every day'], () => false).map(tool => tool.name), ['runTests', 'listAutomations']);
	});

	const built = process.env['TEENVA_RUNTIME'];
	(built && existsSync(built) ? test : test.skip)('runs the built agent against a scripted model', async () => {
		const runtime = createRequire(import.meta.url)(built!) as ITeenvaRuntime;
		await runtime.loadKnowledge();
		writeFileSync(join(folder, 'a.txt'), 'old\n');
		let step = 0;
		answer = () => {
			const calls: [string, object][][] = [
				[['read_files', { files: [{ path: 'a.txt' }] }]],
				[['edit', { path: 'a.txt', old: 'old', new: 'new' }]],
				[['finish', { summary: 'Changed the file.' }]],
			];
			const next = calls[Math.min(step++, 2)];
			return { output: next.map(([name, input], index) => ({ type: 'function_call' as const, callId: `c${step}-${index}`, name, argumentsJson: JSON.stringify(input) })), usage: { inputTokens: 10, outputTokens: 5 } };
		};
		const { agent, requests, edits } = create(runtime);
		await start(agent);
		await agent.chats.sendMessage(chat, 'Change old to new in a.txt', [URI.file(folder)], undefined, 'turn-1', undefined, session);
		const [turn] = await agent.chats.getMessages(chat, session);
		assert.strictEqual(readFileSync(join(folder, 'a.txt'), 'utf8'), 'new\n');
		assert.strictEqual(turn.state, TurnState.Complete);
		assert.strictEqual(edits.length, 2);
		assert.strictEqual(requests[0].vendor, 'customendpoint');
		assert.strictEqual(requests[0].modelId, 'Teenva AI/teenva-ai');
		assert.ok(requests[0].tools!.length > 5);
	});
});
