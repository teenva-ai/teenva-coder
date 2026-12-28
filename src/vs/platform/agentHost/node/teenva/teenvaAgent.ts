/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { observableValue } from '../../../../base/common/observable.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import {
	COPILOT_CLI_AGENT_PROVIDER_ID, resolveAgentChatContext, resolveAgentHostInstructions,
	type AgentChatMigrationResult, type AgentProvider, type AgentSignal, type IActiveClient, type IAgent, type IAgentChatContext, type IAgentChatDataChange, type IAgentChatMetadata, type IAgentChats,
	type IAgentCreateChatOptions, type IAgentCreateChatResult, type IAgentDescriptor, type IAgentDiscoveredChat, type IAgentMaterializeChatEvent, type IAgentModelInfo, type IAgentResolveChatConfigParams, type IAgentSessionProjectInfo, type IAgentSpawnChatEvent,
} from '../../common/agent.js';
import { getByokLmAgentModelId } from '../../common/agentHostByokLm.js';
import { IAgentHostCheckpointService } from '../../common/agentHostCheckpointService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { migrateLegacyAutopilotConfig, platformSessionSchema, type AutoApproveLevel, type SessionMode } from '../../common/agentHostSchema.js';
import { createAgentModelByokMeta } from '../../common/agentModelByokMeta.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../../common/state/protocol/commands.js';
import type { ModelSelection, ProtectedResourceMetadata, ToolDefinition } from '../../common/state/protocol/state.js';
import type { ChatInputAnswer, ChatInputResponseKind, Customization, MessageAttachment, PendingMessage, ToolCallResult, Turn } from '../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { projectFromCopilotContext } from '../shared/copilotGitProject.js';
import { FileEditTracker } from '../shared/fileEditTracker.js';
import { ensureWorkspacelessScratchDir } from '../workspacelessScratchDir.js';
import { TeenvaChat, type ITeenvaChatServices, type ITeenvaEditTracker } from './teenvaChat.js';
import { cutChat, TeenvaChatStore, type ITeenvaSavedChat } from './teenvaChatStore.js';
import { TeenvaCustomizations } from './teenvaCustomizations.js';
import { TeenvaTerminals } from './teenvaTerminals.js';
import { TeenvaBridgeModel } from './teenvaModel.js';
import type { ITeenvaRuntimeLoader } from './teenvaRuntime.js';

/** Until the internal ids are renamed the window knows its main agent under this id. */
export const TEENVA_AGENT_PROVIDER_ID: AgentProvider = COPILOT_CLI_AGENT_PROVIDER_ID;

const DEFAULT_MODEL = 'teenva-ai';
const MODEL_WAIT_MS = 15_000;

type ChatContext = URI | IAgentChatContext;

/** What the host keeps for each chat: the name of its file. */
function encodeChatData(id: string): string {
	return JSON.stringify({ teenvaChat: id });
}

function decodeChatData(data: string | undefined): string | undefined {
	try {
		const id = data ? (JSON.parse(data) as { teenvaChat?: unknown }).teenvaChat : undefined;
		return typeof id === 'string' ? id : undefined;
	} catch {
		return undefined;
	}
}

/** The Teenva agent as the agent of the Agents window. The model and its key stay in the editor window. */
export class TeenvaAgent extends Disposable implements IAgent {

	readonly id = TEENVA_AGENT_PROVIDER_ID;
	readonly agentHostCapabilities = { workspaceConversion: false } as const;

	private readonly _onDidChatProgress = this._register(new Emitter<AgentSignal>());
	readonly onDidChatProgress = this._onDidChatProgress.event;
	private readonly _onDidMaterializeChat = this._register(new Emitter<IAgentMaterializeChatEvent>());
	readonly onDidMaterializeChat = this._onDidMaterializeChat.event;
	readonly onDidChangeChatData: Event<IAgentChatDataChange> = Event.None;
	readonly onDidSpawnChat: Event<IAgentSpawnChatEvent> = Event.None;
	readonly onDidDiscoverChats: Event<readonly IAgentDiscoveredChat[]> = Event.None;

	private readonly _models = observableValue<readonly IAgentModelInfo[]>(this, []);
	readonly models = this._models;

	private readonly _chats = this._register(new DisposableMap<string, TeenvaChat>());
	private readonly _clients = new Map<string, Map<string, IActiveClient>>();
	private readonly _saved: TeenvaChatStore;
	private readonly _services: ITeenvaChatServices;

	private readonly _customizations: TeenvaCustomizations;
	private readonly _onDidChangeClients = this._register(new Emitter<void>());
	readonly onDidCustomizationsChange: Event<void>;

	constructor(
		private readonly _runtime: ITeenvaRuntimeLoader,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IByokLmBridgeRegistry private readonly _bridges: IByokLmBridgeRegistry,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostGitService private readonly _gitService: IAgentHostGitService,
		@IAgentHostCheckpointService private readonly _checkpointService: IAgentHostCheckpointService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._customizations = this._register(this._instantiationService.createInstance(TeenvaCustomizations));
		this.onDidCustomizationsChange = Event.any(this._customizations.onDidChange, this._onDidChangeClients.event);
		this._saved = new TeenvaChatStore(join(this._environmentService.userDataPath, 'teenvaAgentChats'));
		this._services = {
			runtime: () => this._runtime.load(),
			store: this._saved,
			fire: signal => this._onDidChatProgress.fire(signal),
			createModel: (runtime, modelId, events, clientId) => new TeenvaBridgeModel(runtime, () => this._bridges.getServingConnection(clientId), modelId, events),
			resolveModel: (selection, clientId) => this._resolveModel(selection, clientId),
			readMode: chat => this._configurationService.getChatEffectiveValue(this._configTarget(chat), platformSessionSchema, SessionConfigKey.Mode) ?? 'interactive',
			setMode: (chat, mode) => this._configurationService.updateChatConfig(this._configTarget(chat), { [SessionConfigKey.Mode]: mode }),
			clientTools: (chat, preferred) => this._clientTools(chat.resource, preferred),
			createTerminals: chat => this._instantiationService.createInstance(TeenvaTerminals, {
				storage: chat.context.resource,
				chat: chat.resource,
				session: () => chat.context.owner.get(),
			}),
			customizations: (chat, prompt, clientId) => this._customizations.resolve({
				chat: chat.resource,
				// The first entry of a name wins, so the window that sent the message comes first.
				clients: this._clientsOf(chat.resource).sort((a, b) => Number(b.clientId === clientId) - Number(a.clientId === clientId)),
				agent: chat.agent,
				prompt,
			}),
		};
		this._refreshModels();
		this._register(this._bridges.onDidChangeModels(() => this._refreshModels()));
		this._register(toDisposable(() => this._clients.clear()));
	}

	getDescriptor(): IAgentDescriptor {
		return {
			provider: this.id,
			displayName: localize('teenva.agent.name', "Teenva Agent"),
			description: localize('teenva.agent.description', "Plans, edits, runs and checks code in your project"),
			capabilities: { multipleChats: { fork: true }, multipleWorkingDirectories: {} },
		};
	}

	// ---- Models

	private _refreshModels(): void {
		const models = this._bridges.getModels().map((model): IAgentModelInfo => ({
			provider: this.id,
			id: getByokLmAgentModelId(model),
			name: model.name ?? model.id,
			maxContextWindow: model.maxContextWindowTokens,
			maxPromptTokens: model.maxPromptTokens,
			maxOutputTokens: model.maxOutputTokens,
			supportsVision: model.supportsVision ?? false,
			_meta: createAgentModelByokMeta(model.modelIdentifier),
		}));
		// The window starts with the first model.
		models.sort((a, b) => Number(isDefaultModel(b.id)) - Number(isDefaultModel(a.id)));
		this._models.set(models, undefined);
	}

	private async _resolveModel(selection: ModelSelection | undefined, clientId?: string): Promise<{ id: string; vision: boolean; maxInputTokens?: number; maxOutputTokens?: number }> {
		const find = () => this._models.get().find(model => model.id === selection?.id) ?? (selection ? undefined : this._models.get()[0]);
		let model = find();
		if (!model) {
			await this._waitForModels(selection?.id);
			// A chat whose model is gone goes on with the main model.
			model = find() ?? this._models.get()[0];
		}
		if (!model) {
			throw new Error(localize('teenva.noModel', "No model is available. Check the Teenva AI model and its key in Manage Models."));
		}
		// Model ids can differ between windows. The window that sent the message answers it, so its own id counts.
		const own = this._bridges.getModels(clientId);
		if (!own.some(item => getByokLmAgentModelId(item) === model.id)) {
			const other = own.find(item => isDefaultModel(getByokLmAgentModelId(item))) ?? own[0];
			if (other) {
				return { id: getByokLmAgentModelId(other), vision: other.supportsVision ?? false, maxInputTokens: other.maxPromptTokens, maxOutputTokens: other.maxOutputTokens };
			}
		}
		return { id: model.id, vision: model.supportsVision, maxInputTokens: model.maxPromptTokens, maxOutputTokens: model.maxOutputTokens };
	}

	private async _waitForModels(id: string | undefined): Promise<void> {
		if (id) {
			await this._bridges.whenModelAvailable(id, MODEL_WAIT_MS, CancellationToken.None);
			return;
		}
		await new Promise<void>(resolve => {
			const done = () => {
				clearTimeout(timer);
				listener.dispose();
				resolve();
			};
			const timer = setTimeout(done, MODEL_WAIT_MS);
			const listener = this._bridges.onDidChangeModels(() => {
				if (this._bridges.getModels().length > 0) {
					done();
				}
			});
		});
	}

	// ---- Chats

	readonly chats: IAgentChats = {
		createChat: (chat, context, options) => this._createChat(chat, context, options),
		disposeChat: (chat, context) => this._disposeChat(chat, context),
		canReleaseChat: async chat => !this._chats.get(chat.toString())?.busy,
		isChatHeldInUse: chat => this._chats.get(chat.toString())?.busy ?? false,
		releaseChat: async chat => {
			const held = this._chats.get(chat.toString());
			if (held?.started && !held.busy) {
				await held.save();
				this._chats.deleteAndDispose(chat.toString());
			}
		},
		sendMessage: (chat, prompt, workingDirectories, attachments, turnId, senderClientId, clientTypeOrContext, context) =>
			this._sendMessage(chat, prompt, workingDirectories, attachments, turnId, senderClientId, context ?? (typeof clientTypeOrContext === 'object' ? clientTypeOrContext : undefined)),
		abort: async chat => this._chats.get(chat.toString())?.abort(),
		getModel: chat => this._chats.get(chat.toString())?.model,
		changeModel: async (chat, model) => {
			const target = this._requireChat(chat);
			target.model = model;
			if (target.started) {
				await target.save();
			}
		},
		changeAgent: async (chat, agent) => {
			const target = this._requireChat(chat);
			target.agent = agent;
			if (target.started) {
				await target.save();
			}
		},
		getMessages: async (chat): Promise<readonly Turn[]> => this._chats.get(chat.toString())?.turns ?? [],
	};

	private _requireChat(chat: URI): TeenvaChat {
		const found = this._chats.get(chat.toString());
		if (!found) {
			throw new Error(`Unknown chat ${chat.toString()}`);
		}
		return found;
	}

	private _addChat(id: string, chat: URI, context: ChatContext): TeenvaChat {
		const resolved = resolveAgentChatContext(context, chat);
		const tracker = this._instantiationService.createInstance(FileEditTracker, { storage: resolved.resource, chat }, () => resolved.owner.get().toString(), this.id, undefined);
		const edits: ITeenvaEditTracker = {
			before: path => tracker.trackEditStart(path),
			after: async (path, turnId, toolCallId, toolName, modelId) => {
				await tracker.completeEdit(path);
				return tracker.takeCompletedEdit(turnId, toolCallId, path, toolName, undefined, modelId, false, undefined, chat.toString());
			},
			dispose: () => tracker.dispose(),
		};
		const added = new TeenvaChat(id, chat, resolved, edits, this._services);
		this._chats.set(chat.toString(), added);
		return added;
	}

	private async _createChat(chat: URI, context: ChatContext, options: IAgentCreateChatOptions | undefined): Promise<IAgentCreateChatResult> {
		const added = this._addChat(generateUuid(), chat, context);
		added.model = options?.model;
		added.agent = options?.agent;
		added.workingDirectories = options?.workingDirectories ?? [];
		if (options?.activeClient) {
			const { clientId, displayName, tools, customizations } = options.activeClient;
			const client = this.getOrCreateActiveClient(chat, context, { clientId, displayName });
			client.tools = tools;
			client.customizations = customizations ?? [];
		}
		const project = options?.project ?? await this._projectOf(added.workingDirectories[0]);
		const result: IAgentCreateChatResult = {
			project,
			resolvedWorkingDirectory: added.workingDirectories[0],
			providerData: encodeChatData(added.id),
		};
		if (!options?.fork) {
			// The folder can still change until the first message, for example to a new worktree.
			return { ...result, provisional: true };
		}
		const { source, turnId, turnIdMapping } = options.fork;
		const copy = cutChat(this._requireChat(source).snapshot(), turnId);
		const rename = (id: string) => turnIdMapping?.get(id) ?? id;
		added.restore({
			...copy,
			startTime: Date.now(),
			workingDirectories: added.workingDirectories.length > 0 ? added.workingDirectories.map(folder => folder.toString()) : copy.workingDirectories,
			model: options.model ?? copy.model,
			agent: options.agent ?? copy.agent,
			turns: copy.turns.map(turn => ({ ...turn, id: rename(turn.id) })),
			messageCounts: Object.fromEntries(Object.entries(copy.messageCounts).map(([id, count]) => [rename(id), count])),
		});
		await added.save();
		return { ...result, resolvedWorkingDirectory: added.workingDirectories[0] };
	}

	async materializeChat(chat: URI, context: ChatContext, providerData: string | undefined): Promise<IAgentCreateChatResult | void> {
		if (this._chats.has(chat.toString())) {
			return;
		}
		const id = decodeChatData(providerData);
		if (!id) {
			throw new Error(`The chat ${chat.toString()} was not made by the Teenva agent and cannot be continued.`);
		}
		const saved = await this._saved.read(id);
		const added = this._addChat(id, chat, context);
		if (saved) {
			added.restore(saved);
		}
		return { providerData, project: await this._projectOf(added.workingDirectories[0]), resolvedWorkingDirectory: added.workingDirectories[0], ...(saved ? {} : { provisional: true }) };
	}

	private async _disposeChat(chat: URI, _context: ChatContext): Promise<void> {
		const key = chat.toString();
		const held = this._chats.get(key);
		this._clients.delete(key);
		this._chats.deleteAndDispose(key);
		if (held) {
			await this._saved.delete(held.id);
		}
	}

	private async _sendMessage(chat: URI, prompt: string, workingDirectories: readonly URI[] | URI | undefined, attachments: readonly MessageAttachment[] | undefined, turnId: string | undefined, senderClientId: string | undefined, context: ChatContext | undefined): Promise<void> {
		const target = this._requireChat(chat);
		if (context) {
			target.context = resolveAgentChatContext(context, chat);
		}
		const folders = URI.isUri(workingDirectories) ? [workingDirectories] : workingDirectories ?? [];
		if (folders.length > 0) {
			target.workingDirectories = folders;
		}
		if (target.workingDirectories.length === 0) {
			target.workingDirectories = [await ensureWorkspacelessScratchDir(this._environmentService.userHome, target.id)];
		}
		if (!target.started) {
			target.started = true;
			await target.save();
			const project = await this._projectOf(target.workingDirectories[0]);
			void this._checkpointService.captureBaselineCheckpoint(target.context.owner.get(), target.workingDirectories)
				.catch(error => this._logService.warn('[Teenva] The first checkpoint failed', error));
			this._onDidMaterializeChat.fire({ chat, workingDirectories: target.workingDirectories, project, result: { providerData: encodeChatData(target.id), project } });
		}
		await target.send({ turnId: turnId ?? generateUuid(), prompt, attachments: attachments ?? [], senderClientId, hostInstructions: resolveAgentHostInstructions(target.context) ?? [] });
	}

	private async _projectOf(folder: URI | undefined): Promise<IAgentSessionProjectInfo | undefined> {
		return folder ? projectFromCopilotContext({ cwd: folder.fsPath }, this._gitService) : undefined;
	}

	async truncateChat(chat: URI, turnId: string | undefined): Promise<void> {
		await this._requireChat(chat).truncate(turnId);
	}

	sendSteeringMessage(chat: URI, message: PendingMessage): boolean | Promise<boolean> {
		return this._chats.get(chat.toString())?.steer(message) ?? false;
	}

	withdrawSteeringMessage(chat: URI, messageId: string): void {
		this._chats.get(chat.toString())?.withdrawSteering(messageId);
	}

	async setWorkingDirectory(chat: URI, _context: ChatContext, workingDirectory: URI): Promise<void> {
		const target = this._requireChat(chat);
		target.workingDirectories = [workingDirectory, ...target.workingDirectories.slice(1)];
		if (target.started) {
			await target.save();
		}
	}

	async getChatMetadata(chat: URI, _context: ChatContext, providerData?: string): Promise<IAgentChatMetadata | undefined> {
		const held = this._chats.get(chat.toString());
		const id = held?.id ?? decodeChatData(providerData);
		const saved: ITeenvaSavedChat | undefined = held?.started ? held.snapshot() : id ? await this._saved.read(id) : undefined;
		if (!saved) {
			return undefined;
		}
		const workingDirectories = saved.workingDirectories.map(folder => URI.parse(folder));
		return {
			chat,
			startTime: saved.startTime,
			modifiedTime: saved.modifiedTime,
			project: await this._projectOf(workingDirectories[0]),
			summary: saved.turns[0]?.message.text.replace(/\s+/g, ' ').trim().slice(0, 80),
			model: saved.model,
			workingDirectories,
		};
	}

	async listChatsToMigrate(): Promise<AgentChatMigrationResult> {
		return [];
	}

	// ---- Windows

	getOrCreateActiveClient(chat: URI, _context: ChatContext, client: { readonly clientId: string; readonly displayName?: string }): IActiveClient {
		const key = chat.toString();
		let clients = this._clients.get(key);
		if (!clients) {
			this._clients.set(key, clients = new Map());
		}
		let handle = clients.get(client.clientId);
		if (!handle) {
			const changed = this._onDidChangeClients;
			let customizations: IActiveClient['customizations'] = [];
			handle = {
				clientId: client.clientId,
				displayName: client.displayName,
				tools: [],
				get customizations() { return customizations; },
				set customizations(value) {
					if (!equals(customizations, value)) {
						customizations = value;
						changed.fire();
					}
				},
			};
			clients.set(client.clientId, handle);
		}
		return handle;
	}

	removeActiveClient(chat: URI, _context: ChatContext, clientId: string): void {
		if (this._clients.get(chat.toString())?.delete(clientId)) {
			this._onDidChangeClients.fire();
		}
	}

	private _clientsOf(chat: URI): IActiveClient[] {
		return [...this._clients.get(chat.toString())?.values() ?? []];
	}

	/** One window runs the tools: the one the message came from, or else the last one that offers any. */
	private _clientTools(chat: URI, preferred: string | undefined): { clientId: string; tools: readonly ToolDefinition[] } | undefined {
		const clients = this._clientsOf(chat).filter(client => client.tools.length > 0);
		const client = clients.find(candidate => candidate.clientId === preferred) ?? clients.at(-1);
		return client && { clientId: client.clientId, tools: client.tools };
	}

	onClientToolCallComplete(chat: URI, toolCallId: string, result: ToolCallResult): void {
		if (!this._chats.get(chat.toString())?.completeClientTool(toolCallId, result)) {
			this._logService.trace(`[Teenva] Nobody waits for the tool call ${toolCallId}`);
		}
	}

	respondToPermissionRequest(requestId: string, approved: boolean): void {
		for (const chat of this._chats.values()) {
			if (chat.respondToApproval(requestId, approved)) {
				return;
			}
		}
	}

	respondToUserInputRequest(requestId: string, response: ChatInputResponseKind, answers?: Record<string, ChatInputAnswer>): void {
		for (const chat of this._chats.values()) {
			if (chat.respondToQuestion(requestId, response, answers)) {
				return;
			}
		}
	}

	// ---- Settings

	private _configTarget(chat: TeenvaChat): { session: string; chat: string } {
		return { session: chat.context.owner.get().toString(), chat: chat.resource.toString() };
	}

	async resolveChatConfig(params: IAgentResolveChatConfigParams): Promise<ResolveSessionConfigResult> {
		return {
			schema: platformSessionSchema.toProtocol(),
			values: platformSessionSchema.validateOrDefault(migrateLegacyAutopilotConfig(params.config), {
				[SessionConfigKey.AutoApprove]: 'default' satisfies AutoApproveLevel,
				[SessionConfigKey.Mode]: 'interactive' satisfies SessionMode,
			}),
		};
	}

	getInheritedChatConfig(config: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
		const inherited = Object.fromEntries([SessionConfigKey.AutoApprove, SessionConfigKey.Permissions].filter(key => config[key] !== undefined).map(key => [key, config[key]]));
		return Object.keys(inherited).length > 0 ? inherited : undefined;
	}

	getAutonomousSessionConfig(): Record<string, unknown> {
		return { [SessionConfigKey.Mode]: 'autopilot' satisfies SessionMode };
	}

	async chatConfigCompletions(): Promise<SessionConfigCompletionsResult> {
		return { items: [] };
	}

	async getChatCustomizations(chat: URI): Promise<readonly Customization[]> {
		return this._customizations.list(chat, this._clientsOf(chat));
	}

	// ---- Account

	/** There is no account: the model and its key belong to the editor window. */
	getProtectedResources(): ProtectedResourceMetadata[] {
		return [];
	}

	async authenticate(): Promise<boolean> {
		return false;
	}

	isReadyForAutomation(): boolean {
		return this._models.get().length > 0;
	}

	async shutdown(): Promise<void> {
		for (const chat of this._chats.values()) {
			chat.abort();
		}
	}
}

function isDefaultModel(id: string): boolean {
	return id.endsWith(`/${DEFAULT_MODEL}`);
}
