/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs/promises';
import { DeferredPromise, SequencerByKey } from '../../../../base/common/async.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { isAbsolute, join, relative, resolve, sep } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { AgentPermissionKind, type AgentSignal, type IAgentChatContext } from '../../common/agent.js';
import type { ChatInputRequestWithPlanReview, IAgentHostPlanReviewAction } from '../../common/agentHostPlanReview.js';
import type { SessionMode } from '../../common/agentHostSchema.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import { toToolCallMeta } from '../../common/meta/agentToolCallMeta.js';
import { ActionType, type ChatAction } from '../../common/state/sessionActions.js';
import type { AgentSelection, ModelSelection, ToolDefinition } from '../../common/state/protocol/state.js';
import {
	ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, MessageAttachmentKind, MessageKind, ResponsePartKind,
	ToolCallCancellationReason, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, TurnState, createErrorResponsePart,
	type ChatInputAnswer, type ChatInputQuestion, type ChatInputRequest, type Message, type MessageAttachment, type PendingMessage, type ResponsePart, type ToolCallResult, type ToolCallState, type ToolResultContent, type Turn, type UsageInfo,
} from '../../common/state/sessionState.js';
import { cutChat, type ITeenvaSavedChat, type TeenvaChatStore } from './teenvaChatStore.js';
import type { ITeenvaChatCustomizations, ITeenvaTerminals } from './teenvaFeatures.js';
import type { ITeenvaCommandOutput, ITeenvaDiskHost, ITeenvaImage, ITeenvaMessage, ITeenvaModel, ITeenvaQuestion, ITeenvaRunResult, ITeenvaRuntime, ITeenvaToolEvent, TeenvaMode } from './teenvaRuntime.js';
import { isClientMcpToolName } from '../../common/clientMcpToolName.js';
import type { ITeenvaModelEvents } from './teenvaModel.js';
import { describeTool, HIDDEN_TOOLS, isBrowserTool, pickClientTools, type ITeenvaToolLabel } from './teenvaTools.js';

const IMAGE_TYPE = /^image\/(png|jpeg|gif|webp|bmp)$/;
const MAX_RULES = 24_000;
const NOBODY_THERE = 'The user is not available. Decide yourself, pick the safest sensible option, and say in your final message what you chose.';

/** Records the edits of one file so the window can show and undo them. */
export interface ITeenvaEditTracker extends IDisposable {
	before(path: string): Promise<void>;
	after(path: string, turnId: string, toolCallId: string, toolName: string, modelId: string): Promise<ToolResultContent | undefined>;
}

/** What a chat needs from its agent. */
export interface ITeenvaChatServices {
	readonly runtime: () => Promise<ITeenvaRuntime>;
	readonly store: TeenvaChatStore;
	fire(signal: AgentSignal): void;
	/** `clientId` is the window that sent the message. It is asked first. */
	createModel(runtime: ITeenvaRuntime, modelId: string, events: ITeenvaModelEvents, clientId: string | undefined): ITeenvaModel;
	/** The model of this chat, once the window offers it. */
	resolveModel(selection: ModelSelection | undefined, clientId: string | undefined): Promise<{ id: string; vision: boolean; maxInputTokens?: number; maxOutputTokens?: number }>;
	readMode(chat: TeenvaChat): SessionMode;
	setMode(chat: TeenvaChat, mode: SessionMode): void;
	/** The tools of the connected windows and the window that runs each. */
	clientTools(chat: TeenvaChat, preferredClient: string | undefined): { clientId: string; tools: readonly ToolDefinition[] } | undefined;
	createTerminals?(chat: TeenvaChat): ITeenvaTerminals;
	customizations?(chat: TeenvaChat, prompt: string, clientId: string | undefined): Promise<ITeenvaChatCustomizations>;
}

interface IRunningTool {
	readonly id: string;
	readonly name: string;
	readonly label: ITeenvaToolLabel;
	readonly client: boolean;
	readonly edits: ToolResultContent[];
	/** The live output of each command of this call. */
	readonly terminals: Map<string, ToolResultContent>;
	denied?: boolean;
}

interface IActiveTurn {
	id: string;
	startedAt: number;
	message: Message;
	parts: ResponsePart[];
	usage: UsageInfo | undefined;
	open: { kind: ResponsePartKind.Markdown | ResponsePartKind.Reasoning; id: string; index: number } | undefined;
	streamed: string;
	readonly tools: Map<string, IRunningTool>;
	aborted: boolean;
	readonly onAbort: Set<() => void>;
	readonly steering: { message: PendingMessage; taken: DeferredPromise<boolean> }[];
	readonly senderClientId: string | undefined;
	/** Turns that ended because the user's next message was handed to the running agent. */
	readonly steered: { readonly turnId: string; readonly nextText: string }[];
	host: ITeenvaDiskHost | undefined;
	modelId: string;
}

export interface ITeenvaSendRequest {
	readonly turnId: string;
	readonly prompt: string;
	readonly attachments: readonly MessageAttachment[];
	readonly senderClientId: string | undefined;
	readonly hostInstructions: readonly string[];
}

/** One chat of the Agents window. It runs the Teenva agent and reports what happens. */
export class TeenvaChat extends Disposable {

	private readonly _queue = new SequencerByKey<string>();
	private readonly _approvals = new Map<string, DeferredPromise<boolean>>();
	private readonly _clientCalls = new Map<string, DeferredPromise<ToolCallResult>>();
	private readonly _questions = new Map<string, DeferredPromise<Record<string, ChatInputAnswer> | undefined>>();

	private _turn: IActiveTurn | undefined;
	private _turns: Turn[] = [];
	private _messages: ITeenvaMessage[] = [];
	private _messageCounts: Record<string, number> = {};
	private _startTime = Date.now();
	private readonly _terminals: ITeenvaTerminals | undefined;

	workingDirectories: readonly URI[] = [];
	model: ModelSelection | undefined;
	/** The custom agent the user chose. */
	agent: AgentSelection | undefined;
	/** False until the first message: such a chat is not saved. */
	started = false;

	constructor(
		readonly id: string,
		readonly resource: URI,
		public context: IAgentChatContext,
		private readonly _edits: ITeenvaEditTracker,
		private readonly _services: ITeenvaChatServices,
	) {
		super();
		this._register(this._edits);
		const terminals = this._services.createTerminals?.(this);
		this._terminals = terminals && this._register(terminals);
	}

	get turns(): readonly Turn[] {
		return this._turns;
	}

	get busy(): boolean {
		return this._turn !== undefined;
	}

	// ---- Saving

	restore(saved: ITeenvaSavedChat): void {
		this._turns = [...saved.turns];
		this._messages = [...saved.messages];
		this._messageCounts = { ...saved.messageCounts };
		this._startTime = saved.startTime;
		this.workingDirectories = saved.workingDirectories.map(folder => URI.parse(folder));
		this.model = saved.model;
		this.agent = saved.agent;
		this._terminals?.restore(this._turns);
		this.started = true;
	}

	snapshot(): ITeenvaSavedChat {
		return {
			version: 1,
			startTime: this._startTime,
			modifiedTime: Date.now(),
			workingDirectories: this.workingDirectories.map(folder => folder.toString()),
			...(this.model ? { model: this.model } : {}),
			...(this.agent ? { agent: this.agent } : {}),
			turns: this._turns,
			messages: this._messages,
			messageCounts: this._messageCounts,
		};
	}

	save(): Promise<void> {
		return this._services.store.write(this.id, this.snapshot());
	}

	/** Goes back to the end of `turnId`, or to an empty chat. */
	truncate(turnId: string | undefined): Promise<void> {
		return this._queue.queue('run', async () => {
			const cut = cutChat(this.snapshot(), turnId);
			this._turns = [...cut.turns];
			this._messages = [...cut.messages];
			this._messageCounts = { ...cut.messageCounts };
			await this.save();
		});
	}

	// ---- Running

	send(request: ITeenvaSendRequest): Promise<void> {
		return this._queue.queue('run', () => this._run(request));
	}

	abort(): void {
		const turn = this._turn;
		if (!turn || turn.aborted) {
			return;
		}
		turn.aborted = true;
		turn.host?.stopCommands();
		for (const stop of [...turn.onAbort]) {
			stop();
		}
	}

	override dispose(): void {
		this.abort();
		super.dispose();
	}

	/** Hands a message to the running agent. False when the run ended before the agent read it. */
	steer(message: PendingMessage): Promise<boolean> | boolean {
		const turn = this._turn;
		if (!turn || turn.aborted || !message.message.text.trim()) {
			return false;
		}
		const taken = new DeferredPromise<boolean>();
		turn.steering.push({ message, taken });
		return taken.p;
	}

	withdrawSteering(messageId: string): void {
		const steering = this._turn?.steering ?? [];
		const index = steering.findIndex(item => item.message.id === messageId);
		if (index >= 0) {
			steering.splice(index, 1)[0].taken.complete(false);
		}
	}

	private async _run(request: ITeenvaSendRequest): Promise<void> {
		const turn: IActiveTurn = {
			id: request.turnId,
			startedAt: Date.now(),
			message: { text: request.prompt, origin: { kind: MessageKind.User }, ...(request.attachments.length > 0 ? { attachments: [...request.attachments] } : {}) },
			parts: [],
			usage: undefined,
			open: undefined,
			streamed: '',
			tools: new Map(),
			aborted: false,
			onAbort: new Set(),
			steering: [],
			senderClientId: request.senderClientId,
			steered: [],
			host: undefined,
			modelId: '',
		};
		this._turn = turn;
		try {
			const problem = await this._runAgent(turn, request);
			this._finishTurn(turn, turn.aborted ? TurnState.Cancelled : problem ? TurnState.Error : TurnState.Complete, problem);
		} catch (error) {
			this._finishTurn(turn, turn.aborted ? TurnState.Cancelled : TurnState.Error, error instanceof Error ? error.message : String(error));
		} finally {
			this._turn = undefined;
			for (const { taken } of turn.steering) {
				taken.complete(false);
			}
			await this.save();
		}
	}

	/** Runs the agent until the turn is over. Returns the error to show, if any. */
	private async _runAgent(turn: IActiveTurn, request: ITeenvaSendRequest): Promise<string | undefined> {
		const runtime = await this._services.runtime();
		const model = await this._services.resolveModel(this.model, turn.senderClientId);
		if (turn.aborted) {
			return undefined;
		}
		turn.modelId = model.id;
		const [root, ...extra] = this.workingDirectories.map(folder => folder.fsPath);
		const host = this._createHost(turn, runtime, root, extra);
		turn.host = host;
		const profile = runtime.teenvaProfile({ id: model.id, vision: model.vision, maxInputTokens: model.maxInputTokens, maxOutputTokens: model.maxOutputTokens });
		const bridge = this._services.createModel(runtime, model.id, {
			onReasoning: delta => this._stream(turn, ResponsePartKind.Reasoning, delta),
			onUsage: usage => {
				turn.usage = { ...usage, model: model.id };
				this._fire({ type: ActionType.ChatUsage, turnId: turn.id, usage: turn.usage });
			},
		}, turn.senderClientId);
		const custom = await this._services.customizations?.(this, request.prompt, turn.senderClientId);
		if (turn.aborted) {
			return undefined;
		}
		if (custom?.problems.length) {
			this._stream(turn, ResponsePartKind.Markdown, `${custom.problems.map(problem => `> ${problem}`).join('\n')}\n\n`);
		}
		const rules = [...await readProjectRules(root), ...custom?.rules ?? [], ...request.hostInstructions];
		const attached = await readAttachments(request.attachments, model.vision);
		const called = custom?.invokedSkills.length
			? `The user called ${custom.invokedSkills.map(name => `/${name}`).join(', ')}. Before anything else, load it with load_skill: ${custom.invokedSkills.join(', ')}.`
			: '';
		let message = [request.prompt, called, attached.text].filter(Boolean).join('\n\n');
		let images: readonly ITeenvaImage[] = attached.images;
		let mode = this._services.readMode(this);
		const steer = new runtime.SteerQueue();
		steer.drain = () => this._takeSteering(turn);

		for (; ;) {
			turn.streamed = '';
			let result: ITeenvaRunResult;
			try {
				result = await runtime.runAgent({
					model: bridge,
					host,
					profile,
					mode: toTeenvaMode(mode),
					userMessage: message,
					userImages: images,
					initialMessages: this._messages,
					rules,
					globRules: custom?.globRules,
					skills: custom?.skills,
					invokedSkills: custom?.invokedSkills,
					customAgent: custom?.customAgent,
					sessionId: this.id,
					harnessTools: true,
					replayReasoning: true,
					approve: action => this._approve(turn, action),
					askUser: questions => mode === 'autopilot' ? Promise.resolve(NOBODY_THERE) : this._ask(turn, questions),
					onTool: event => this._onTool(turn, event),
					onAssistantDelta: delta => {
						turn.streamed += delta;
						this._stream(turn, ResponsePartKind.Markdown, delta);
					},
					aborted: () => turn.aborted,
					steer,
				});
			} finally {
				this._closeOpenTools(turn);
			}
			for (const { turnId, nextText } of turn.steered) {
				const next = result.messages.findIndex((item, index) => index >= this._messages.length && item.role === 'user' && item.content.includes(nextText.trim()));
				this._messageCounts[turnId] = next >= 0 ? next : result.messages.length;
			}
			turn.steered.length = 0;
			this._messages = result.messages;
			if (turn.aborted || result.stopReason === 'aborted') {
				return undefined;
			}
			// The closing text comes from a tool, so it is not in the stream.
			if (result.finalText && !turn.streamed.includes(result.finalText.trim())) {
				this._stream(turn, ResponsePartKind.Markdown, result.finalText);
			}
			if (result.stopReason === 'error' || result.stopReason === 'auth' || result.stopReason === 'filtered') {
				return result.stopDetail ?? result.stopReason;
			}
			if (result.stopReason !== 'plan') {
				if (result.stopDetail && result.stopReason !== 'finish' && result.stopReason !== 'model_stop') {
					this._stream(turn, ResponsePartKind.Markdown, `\n\n${result.stopDetail}`);
				}
				return undefined;
			}
			const decision = await this._reviewPlan(turn, result.finalText ?? turn.streamed);
			if (turn.aborted || !decision) {
				return undefined;
			}
			images = [];
			if (decision.feedback) {
				message = `Change the plan. My comments:\n${decision.feedback}`;
				continue;
			}
			mode = decision.mode;
			this._services.setMode(this, mode);
			message = 'The plan is approved. Carry it out now.';
		}
	}

	private _createHost(turn: IActiveTurn, runtime: ITeenvaRuntime, root: string, extra: readonly string[]): ITeenvaDiskHost {
		const host = new runtime.DiskHost(root, extra);
		const write = host.writeFile.bind(host);
		const remove = host.deleteFile.bind(host);
		const logs = runtime.workspaceSessionsDir?.(root) ?? join(root, '.teenva', 'sessions');
		const tracked = async (path: string, change: () => Promise<void>) => {
			const file = isAbsolute(path) ? path : resolve(root, path);
			const inLogs = relative(logs, file);
			if (!inLogs.startsWith('..') && !isAbsolute(inLogs)) {
				// The agent's own notes. They must not show up as changes of the project.
				await fs.mkdir(logs, { recursive: true });
				await fs.writeFile(join(logs, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
				return change();
			}
			const tool = this._latestTool(turn);
			await this._edits.before(file);
			await change();
			const edit = await this._edits.after(file, turn.id, tool?.id ?? turn.id, tool?.name ?? 'edit', turn.modelId);
			if (edit) {
				tool?.edits.push(edit);
			}
		};
		host.writeFile = (path, content) => tracked(path, () => write(path, content));
		host.deleteFile = path => tracked(path, () => remove(path));

		const offered = () => {
			const client = this._services.clientTools(this, turn.senderClientId);
			const texts = [...this._turns.map(item => item.message.text), turn.message.text];
			return client && { clientId: client.clientId, tools: pickClientTools(client.tools, texts, text => runtime.needsBrowserTools(text), toTeenvaMode(this._services.readMode(this))) };
		};
		host.listMcpTools = async () => (offered()?.tools ?? []).map(tool => ({
			name: tool.name,
			description: tool.description ?? tool.title ?? tool.name,
			inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
			...(isClientMcpToolName(tool.name) ? { readOnly: tool.annotations?.readOnlyHint === true } : {}),
		}));
		host.onCommandOutput = event => this._onCommandOutput(turn, event);
		host.callMcpTool = async (name, input) => {
			// The list can change after the model saw it, for example when the mode changes.
			if (!offered()?.tools.some(tool => tool.name === name)) {
				throw new Error(`${name} is not available now.`);
			}
			return this._callClientTool(turn, name, input);
		};
		if (this._services.clientTools(this, turn.senderClientId)?.tools.some(tool => isBrowserTool(tool.name))) {
			// The window has a browser the user can see. One browser is enough.
			host.browser = undefined;
		}
		return host;
	}

	// ---- Text

	private _stream(turn: IActiveTurn, kind: ResponsePartKind.Markdown | ResponsePartKind.Reasoning, delta: string): void {
		if (!delta || turn.aborted) {
			return;
		}
		if (turn.open?.kind !== kind) {
			if (!delta.trim()) {
				return;
			}
			const id = generateUuid();
			const part = { kind, id, content: delta } as ResponsePart;
			turn.open = { kind, id, index: turn.parts.push(part) - 1 };
			this._fire({ type: ActionType.ChatResponsePart, turnId: turn.id, part });
			return;
		}
		const { id, index } = turn.open;
		const part = turn.parts[index] as ResponsePart & { content: string };
		turn.parts[index] = { ...part, content: part.content + delta } as ResponsePart;
		this._fire(kind === ResponsePartKind.Markdown
			? { type: ActionType.ChatDelta, turnId: turn.id, partId: id, content: delta }
			: { type: ActionType.ChatReasoning, turnId: turn.id, partId: id, content: delta });
	}

	// ---- Tools

	private _latestTool(turn: IActiveTurn): IRunningTool | undefined {
		return [...turn.tools.values()].at(-1);
	}

	private _onTool(turn: IActiveTurn, event: ITeenvaToolEvent): void {
		if (HIDDEN_TOOLS.has(event.name)) {
			return;
		}
		if (event.phase === 'start') {
			this._startTool(turn, event.id, event.name, event.input);
		} else {
			const tool = turn.tools.get(event.id);
			if (tool) {
				this._endTool(turn, tool, event.success !== false, event.output ?? '');
			}
		}
	}

	private _startTool(turn: IActiveTurn, id: string, name: string, input: unknown): IRunningTool {
		turn.open = undefined;
		const client = this._services.clientTools(this, turn.senderClientId);
		const clientTool = client?.tools.find(candidate => candidate.name === name);
		const label = describeTool(name, input, clientTool?.title);
		const tool: IRunningTool = { id, name, label, client: clientTool !== undefined, edits: [], terminals: new Map() };
		turn.tools.set(id, tool);
		const meta = toToolCallMeta({ toolKind: label.kind, ...(label.kind === 'terminal' ? { language: 'bash' } : {}) });
		const contributor = client && clientTool ? { kind: ToolCallContributorKind.Client as const, clientId: client.clientId } : undefined;
		const base = { toolCallId: id, toolName: name, displayName: label.displayName, ...(contributor ? { contributor } : {}), ...(meta ? { _meta: meta } : {}) };
		this._setTool(turn, { ...base, status: ToolCallStatus.Running, invocationMessage: label.running, toolInput: label.input, confirmed: ToolCallConfirmationReason.NotNeeded });
		this._fire({ type: ActionType.ChatToolCallStart, turnId: turn.id, ...base });
		if (!clientTool) {
			this._fire({ type: ActionType.ChatToolCallReady, turnId: turn.id, toolCallId: id, invocationMessage: label.running, toolInput: label.input, confirmed: ToolCallConfirmationReason.NotNeeded });
		}
		return tool;
	}

	private _endTool(turn: IActiveTurn, tool: IRunningTool, success: boolean, output: string, result?: ToolCallResult): void {
		turn.tools.delete(tool.id);
		turn.open = undefined;
		const done: ToolCallResult = result ?? {
			success,
			pastTenseMessage: tool.label.done,
			content: [...tool.edits, ...tool.terminals.values(), ...(output ? [{ type: ToolResultContentType.Text as const, text: output }] : [])],
			...(success ? {} : { error: { message: output || tool.label.done } }),
		};
		const part = turn.parts.find(item => item.kind === ResponsePartKind.ToolCall && item.toolCall.toolCallId === tool.id);
		if (part?.kind === ResponsePartKind.ToolCall) {
			const { status: _status, confirmed: _confirmed, ...rest } = part.toolCall as Extract<ToolCallState, { status: ToolCallStatus.Running }>;
			this._setTool(turn, tool.denied
				? { ...rest, status: ToolCallStatus.Cancelled, reason: ToolCallCancellationReason.Denied }
				: { ...rest, ...done, status: ToolCallStatus.Completed, confirmed: ToolCallConfirmationReason.NotNeeded });
		}
		// The window reports the end of its own tools, and a refused call is already closed.
		if (!tool.client && !tool.denied) {
			this._fire({ type: ActionType.ChatToolCallComplete, turnId: turn.id, toolCallId: tool.id, result: done });
		}
	}

	/** Shows what a command prints while it runs. The model still gets the result at the end. */
	private _onCommandOutput(turn: IActiveTurn, event: ITeenvaCommandOutput): void {
		const block = this._terminals?.handle(event);
		const tool = turn.tools.get(event.toolCallId);
		if (!block) {
			return;
		}
		if (!tool) {
			this._replaceTerminal(turn, event.toolCallId, block);
			return;
		}
		tool.terminals.set(event.commandId, block);
		const content = [...tool.edits, ...tool.terminals.values()];
		const part = turn.parts.find(item => item.kind === ResponsePartKind.ToolCall && item.toolCall.toolCallId === tool.id);
		if (part?.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.Running) {
			this._setTool(turn, { ...part.toolCall, content });
		}
		this._fire({ type: ActionType.ChatToolCallContentChanged, turnId: turn.id, toolCallId: tool.id, content });
	}

	/** A background command ended after its tool call. The saved chat gets the end of its output. */
	private _replaceTerminal(turn: IActiveTurn, toolCallId: string, block: ToolResultContent): void {
		if (block.type !== ToolResultContentType.Terminal) {
			return;
		}
		const replace = (parts: readonly ResponsePart[]) => parts.map((part): ResponsePart => part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId && part.toolCall.status === ToolCallStatus.Completed
			? { ...part, toolCall: { ...part.toolCall, content: part.toolCall.content?.map(item => item.type === ToolResultContentType.Terminal && item.resource === block.resource ? block : item) } }
			: part);
		if (this._turn === turn) {
			turn.parts = replace(turn.parts);
		}
		this._turns = this._turns.map(item => ({ ...item, responseParts: replace(item.responseParts) }));
		if (this.started) {
			void this.save();
		}
	}

	private _setTool(turn: IActiveTurn, toolCall: ToolCallState): void {
		const part: ResponsePart = { kind: ResponsePartKind.ToolCall, toolCall };
		const index = turn.parts.findIndex(item => item.kind === ResponsePartKind.ToolCall && item.toolCall.toolCallId === toolCall.toolCallId);
		if (index < 0) {
			turn.parts.push(part);
		} else {
			turn.parts[index] = part;
		}
	}

	private _closeOpenTools(turn: IActiveTurn): void {
		for (const tool of [...turn.tools.values()]) {
			this._endTool(turn, tool, false, localize('teenva.tool.stopped', "Stopped"));
		}
	}

	// ---- Approvals

	private async _approve(turn: IActiveTurn, action: string): Promise<boolean> {
		if (turn.aborted) {
			return false;
		}
		const command = action.startsWith('run ') ? action.slice(4) : undefined;
		// A command the user typed as the message runs without a tool call, so it gets one here.
		const existing = this._latestTool(turn);
		const tool = existing ?? this._startTool(turn, generateUuid(), command !== undefined ? 'run_terminal' : 'approval', command !== undefined ? { command } : { action });
		const path = action.startsWith('delete ') ? action.slice(7) : undefined;
		const approved = await this._wait(turn, this._approvals, tool.id, false, () => this._services.fire({
			kind: 'pending_confirmation',
			chat: this.resource,
			state: {
				status: ToolCallStatus.PendingConfirmation,
				toolCallId: tool.id,
				toolName: tool.name,
				displayName: tool.label.displayName,
				invocationMessage: tool.label.running,
				toolInput: command ?? tool.label.input ?? action,
				confirmationTitle: command !== undefined
					? localize('teenva.approve.command', "Run this command?")
					: localize('teenva.approve.action', "Allow: {0}?", action),
				...(tool.label.kind ? { _meta: toToolCallMeta({ toolKind: tool.label.kind, ...(tool.label.kind === 'terminal' ? { language: 'bash' } : {}) }) } : {}),
			},
			...(command !== undefined
				? { permissionKind: AgentPermissionKind.Shell, shellCommand: command, shellLanguage: 'bash' as const }
				: path !== undefined
					? { permissionKind: AgentPermissionKind.Write, permissionPath: resolve(this.workingDirectories[0].fsPath, path) }
					: { permissionKind: AgentPermissionKind.CustomTool }),
		}));
		tool.denied = !approved;
		if (!existing) {
			this._endTool(turn, tool, approved, '');
		}
		return approved;
	}

	respondToApproval(toolCallId: string, approved: boolean): boolean {
		if (!approved && this._answer(this._clientCalls, toolCallId, { success: false, pastTenseMessage: '', error: { message: 'The user did not allow this. It did not run.' } })) {
			return true;
		}
		return this._answer(this._approvals, toolCallId, approved);
	}

	// ---- Tools of the window

	private async _callClientTool(turn: IActiveTurn, name: string, input: unknown): Promise<{ output: string; images?: ITeenvaImage[] }> {
		const tool = [...turn.tools.values()].reverse().find(candidate => candidate.name === name && candidate.client);
		if (!tool) {
			throw new Error(`No open window offers ${name}.`);
		}
		const stopped: ToolCallResult = { success: false, pastTenseMessage: tool.label.done, error: { message: 'The user stopped this.' } };
		// Without a title the window runs the tool and asks the user itself when that is needed.
		const result = await this._wait(turn, this._clientCalls, tool.id, stopped, () => this._services.fire({
			kind: 'pending_confirmation',
			chat: this.resource,
			state: {
				status: ToolCallStatus.PendingConfirmation,
				toolCallId: tool.id,
				toolName: name,
				displayName: tool.label.displayName,
				invocationMessage: tool.label.running,
				toolInput: JSON.stringify(input ?? {}),
			},
		}));
		const output: string[] = [];
		const images: ITeenvaImage[] = [];
		for (const item of result.content ?? []) {
			if (item.type === ToolResultContentType.Text) {
				output.push(item.text);
			} else if (item.type === ToolResultContentType.EmbeddedResource && IMAGE_TYPE.test(item.contentType)) {
				images.push({ mediaType: item.contentType, base64: item.data });
			}
		}
		if (!result.success) {
			throw new Error(result.error?.message ?? (output.join('\n') || `${name} failed`));
		}
		return { output: output.join('\n') || (images.length > 0 ? 'The image is attached.' : 'Done.'), ...(images.length > 0 ? { images } : {}) };
	}

	completeClientTool(toolCallId: string, result: ToolCallResult): boolean {
		return this._answer(this._clientCalls, toolCallId, result);
	}

	// ---- Questions

	private async _ask(turn: IActiveTurn, questions: readonly ITeenvaQuestion[]): Promise<string> {
		if (questions.length === 0) {
			return 'There was no question. Continue.';
		}
		const items = questions.map((question): ChatInputQuestion => question.options.length > 0
			? { kind: ChatInputQuestionKind.SingleSelect, id: question.id, message: question.prompt, required: true, options: question.options.map(option => ({ id: option, label: option })), allowFreeformInput: true }
			: { kind: ChatInputQuestionKind.Text, id: question.id, message: question.prompt, required: true });
		const answers = await this._request(turn, { id: generateUuid(), questions: items });
		if (!answers) {
			return 'The user did not answer. Choose the safest sensible option and say what you chose.';
		}
		return questions.map(question => `${question.prompt}\nAnswer: ${readAnswer(answers[question.id]) || '(skipped, decide yourself)'}`).join('\n\n');
	}

	private async _reviewPlan(turn: IActiveTurn, plan: string): Promise<{ mode: SessionMode; feedback?: string } | undefined> {
		const questionId = generateUuid();
		const actions: IAgentHostPlanReviewAction[] = [
			{ id: 'interactive', label: localize('teenva.plan.build', "Build"), description: localize('teenva.plan.build.description', "Carry out the plan and ask before risky steps."), default: true },
			{ id: 'autopilot', label: localize('teenva.plan.autopilot', "Build with Autopilot"), description: localize('teenva.plan.autopilot.description', "Carry out the plan without questions.") },
			{ id: 'exit_only', label: localize('teenva.plan.keep', "Not Now"), description: localize('teenva.plan.keep.description', "Keep the plan and stop here.") },
		];
		const request: ChatInputRequestWithPlanReview = withChatInputRequestPurpose({
			id: generateUuid(),
			planReview: { title: localize('teenva.plan.title', "Review Plan"), content: plan, actions, canProvideFeedback: true, answerQuestionId: questionId },
			questions: [{
				kind: ChatInputQuestionKind.SingleSelect as const,
				id: questionId,
				title: localize('teenva.plan.title', "Review Plan"),
				message: localize('teenva.plan.question', "How would you like to proceed?"),
				required: true,
				options: actions.map(action => ({ id: action.id, label: action.label, description: action.description, recommended: action.default })),
				allowFreeformInput: true,
			}],
		}, ChatInputRequestPurpose.PlanReview);
		const answer = (await this._request(turn, request))?.[questionId];
		if (!answer || answer.state === ChatInputAnswerState.Skipped) {
			return undefined;
		}
		const value = answer.value;
		const feedback = value.kind === ChatInputAnswerValueKind.Text ? value.value.trim() : value.kind === ChatInputAnswerValueKind.Selected ? value.freeformValues?.find(item => item.trim())?.trim() : undefined;
		if (feedback) {
			return { mode: 'plan', feedback };
		}
		return value.kind === ChatInputAnswerValueKind.Selected && (value.value === 'interactive' || value.value === 'autopilot') ? { mode: value.value } : undefined;
	}

	private _request(turn: IActiveTurn, request: ChatInputRequest): Promise<Record<string, ChatInputAnswer> | undefined> {
		return this._wait(turn, this._questions, request.id, undefined, () => this._fire({ type: ActionType.ChatInputRequested, request }));
	}

	respondToQuestion(requestId: string, response: ChatInputResponseKind, answers: Record<string, ChatInputAnswer> | undefined): boolean {
		return this._answer(this._questions, requestId, response === ChatInputResponseKind.Accept ? answers ?? {} : undefined);
	}

	/** Waits for an answer from outside. Stop answers with `whenStopped`. */
	private async _wait<T>(turn: IActiveTurn, pending: Map<string, DeferredPromise<T>>, id: string, whenStopped: T, ask: () => void): Promise<T> {
		const answer = new DeferredPromise<T>();
		const stop = () => { void answer.complete(whenStopped); };
		pending.set(id, answer);
		turn.onAbort.add(stop);
		try {
			ask();
			return await answer.p;
		} finally {
			pending.delete(id);
			turn.onAbort.delete(stop);
		}
	}

	private _answer<T>(pending: Map<string, DeferredPromise<T>>, id: string, value: T): boolean {
		const answer = pending.get(id);
		void answer?.complete(value);
		return answer !== undefined;
	}

	// ---- Turns

	/** The agent asks for the next message the user sent meanwhile. That message starts its own turn in the chat. */
	private _takeSteering(turn: IActiveTurn): string | undefined {
		const next = turn.aborted ? undefined : turn.steering.shift();
		if (!next) {
			return undefined;
		}
		void next.taken.complete(true);
		this._closeOpenTools(turn);
		this._finishTurn(turn, TurnState.Complete);
		turn.steered.push({ turnId: turn.id, nextText: next.message.message.text });
		turn.id = generateUuid();
		turn.startedAt = Date.now();
		turn.message = next.message.message;
		turn.parts = [];
		turn.usage = undefined;
		this._fire({ type: ActionType.ChatTurnStarted, turnId: turn.id, startedAt: new Date(turn.startedAt).toISOString(), message: turn.message, queuedMessageId: next.message.id });
		return next.message.message.text;
	}

	private _finishTurn(turn: IActiveTurn, state: TurnState, problem?: string): void {
		turn.open = undefined;
		const duration = Date.now() - turn.startedAt;
		const error = state === TurnState.Error ? createErrorResponsePart({ errorType: 'teenva', message: problem ?? localize('teenva.error', "The agent stopped because of an error.") }) : undefined;
		if (error) {
			turn.parts.push(error);
		}
		this._turns.push({ id: turn.id, startedAt: new Date(turn.startedAt).toISOString(), duration, message: turn.message, responseParts: turn.parts, usage: turn.usage, state });
		this._messageCounts[turn.id] = this._messages.length;
		if (error) {
			this._fire({ type: ActionType.ChatError, turnId: turn.id, duration, part: error });
		} else if (state === TurnState.Complete) {
			this._fire({ type: ActionType.ChatTurnComplete, turnId: turn.id, duration });
		}
	}

	private _fire(action: ChatAction): void {
		this._services.fire({ kind: 'action', resource: this.resource, action });
	}
}

export function toTeenvaMode(mode: SessionMode): TeenvaMode {
	return mode === 'plan' || mode === 'ask' ? mode : 'agent';
}

function readAnswer(answer: ChatInputAnswer | undefined): string {
	if (!answer || answer.state === ChatInputAnswerState.Skipped) {
		return '';
	}
	const value = answer.value;
	const extra = value.kind === ChatInputAnswerValueKind.Selected || value.kind === ChatInputAnswerValueKind.SelectedMany ? value.freeformValues ?? [] : [];
	return [...(Array.isArray(value.value) ? value.value : [String(value.value)]), ...extra].filter(item => item.trim()).join(', ');
}

async function readProjectRules(root: string): Promise<string[]> {
	try {
		const text = (await fs.readFile(join(root, 'AGENTS.md'), 'utf8')).trim();
		return text ? [`Rules from AGENTS.md:\n${text.slice(0, MAX_RULES)}`] : [];
	} catch {
		return [];
	}
}

/** Files and folders are named so the agent can read them itself. Pasted text and images are passed on. */
async function readAttachments(attachments: readonly MessageAttachment[], vision: boolean): Promise<{ text: string; images: ITeenvaImage[] }> {
	const lines: string[] = [];
	const images: ITeenvaImage[] = [];
	for (const attachment of attachments) {
		if (attachment.type === MessageAttachmentKind.EmbeddedResource) {
			if (IMAGE_TYPE.test(attachment.contentType)) {
				images.push({ mediaType: attachment.contentType, base64: attachment.data });
			} else {
				lines.push(`${attachment.label}:\n${decodeBase64(attachment.data).toString()}`);
			}
		} else if (attachment.type === MessageAttachmentKind.Resource) {
			const uri = URI.parse(attachment.uri);
			const path = uri.scheme === 'file' ? uri.fsPath : uri.toString();
			const type = getMediaMime(path) ?? '';
			if (vision && uri.scheme === 'file' && IMAGE_TYPE.test(type)) {
				const data = await fs.readFile(path).catch(() => undefined);
				if (data) {
					images.push({ mediaType: type, base64: data.toString('base64') });
				}
			}
			const range = attachment.selection?.range;
			lines.push(`- ${path.split(sep).join('/')}${range ? ` (lines ${range.start.line + 1}-${range.end.line + 1})` : ''}`);
		} else if (attachment.type === MessageAttachmentKind.Simple && attachment.modelRepresentation) {
			lines.push(`${attachment.label}:\n${attachment.modelRepresentation}`);
		}
	}
	return { text: lines.length > 0 ? `The user attached:\n${lines.join('\n')}` : '', images: vision ? images : [] };
}
