/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createRequire } from 'module';
import { join } from '../../../../base/common/path.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';

/**
 * The parts of the Teenva agent (`teenva-agent/`) that the agent host uses. The agent itself is one bundled file inside
 * the built-in Teenva extension, so the editor chat, the command line and the Agents window all run the same loop.
 */

export type TeenvaMode = 'agent' | 'plan' | 'ask';

export interface ITeenvaImage {
	readonly mediaType: string;
	readonly base64: string;
}

export interface ITeenvaToolCall {
	readonly id: string;
	readonly name: string;
	readonly input: unknown;
}

export interface ITeenvaMessage {
	role: 'user' | 'assistant' | 'tool';
	content: string;
	name?: string;
	toolCallId?: string;
	toolCalls?: ITeenvaToolCall[];
	reasoning?: string;
	images?: ITeenvaImage[];
}

export interface ITeenvaToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
	/** False for a tool that can change something. Helpers that only read do not get it. */
	readonly readOnly?: boolean;
}

export interface ITeenvaModelRequest {
	readonly system: string;
	readonly messages: readonly ITeenvaMessage[];
	readonly tools: readonly ITeenvaToolDefinition[];
	readonly profile: string;
	readonly purpose?: 'turn' | 'summarize';
	readonly signal?: AbortSignal;
	readonly onTextDelta?: (delta: string) => void;
}

export interface ITeenvaModelResponse {
	readonly text?: string;
	readonly reasoning?: string;
	readonly toolCalls?: ITeenvaToolCall[];
	readonly inputTokens?: number;
	readonly completionTokens?: number;
	readonly cachedTokens?: number;
}

export interface ITeenvaModel {
	complete(request: ITeenvaModelRequest): Promise<ITeenvaModelResponse>;
}

export interface ITeenvaToolEvent {
	readonly id: string;
	readonly name: string;
	readonly input: unknown;
	readonly phase: 'start' | 'end';
	readonly success?: boolean;
	readonly output?: string;
}

export interface ITeenvaQuestion {
	readonly id: string;
	readonly prompt: string;
	readonly options: readonly string[];
}

/** A piece of the life of a command. Pieces of one command come in order; commands can overlap. */
export interface ITeenvaCommandOutput {
	/** One id per command, also when a tool call runs several. */
	readonly commandId: string;
	readonly toolCallId: string;
	readonly command: string;
	readonly phase: 'start' | 'data' | 'end';
	/** New text of a `data` piece. */
	readonly text?: string;
	/** Known at the `end`, unless the command was stopped. */
	readonly exitCode?: number;
	readonly background?: boolean;
}

export interface ITeenvaSkill {
	readonly name: string;
	readonly description: string;
	readonly body: string;
	readonly source?: string;
	/** `load_skill` works only after the user typed `/name`. */
	readonly userInvokedOnly?: boolean;
}

/** A rule for files that match one of the patterns. */
export interface ITeenvaGlobRule {
	readonly source: string;
	readonly globs: readonly string[];
	readonly body: string;
}

export interface ITeenvaCustomAgent {
	readonly name: string;
	readonly instructions: string;
	/** Absent means all tools. */
	readonly tools?: readonly string[];
}

export interface ITeenvaDiskHost {
	readonly workspaceRoot: string;
	readFile(path: string): Promise<string>;
	writeFile(path: string, content: string): Promise<void>;
	deleteFile(path: string): Promise<void>;
	stopCommands(): void;
	/** Called for commands that belong to a tool call. */
	onCommandOutput?: (event: ITeenvaCommandOutput) => void;
	browser?: unknown;
	listMcpTools?(): Promise<ITeenvaToolDefinition[]>;
	callMcpTool?(name: string, input: unknown): Promise<{ output: string; images?: ITeenvaImage[] }>;
}

export interface ITeenvaSteerQueue {
	enqueue(text: string): void;
	drain(): string | undefined;
}

export interface ITeenvaRunOptions {
	readonly model: ITeenvaModel;
	readonly host: ITeenvaDiskHost;
	readonly profile: unknown;
	readonly mode: TeenvaMode;
	readonly userMessage: string;
	readonly userImages?: readonly ITeenvaImage[];
	readonly initialMessages: readonly ITeenvaMessage[];
	readonly rules?: readonly string[];
	readonly globRules?: readonly ITeenvaGlobRule[];
	readonly skills?: readonly ITeenvaSkill[];
	readonly invokedSkills?: readonly string[];
	readonly customAgent?: ITeenvaCustomAgent;
	readonly sessionId: string;
	readonly harnessTools: true;
	readonly replayReasoning: true;
	readonly approve: (action: string) => Promise<boolean>;
	readonly askUser: (questions: readonly ITeenvaQuestion[]) => Promise<string>;
	readonly onTool: (event: ITeenvaToolEvent) => void;
	readonly onAssistantDelta: (delta: string) => void;
	readonly aborted: () => boolean;
	readonly steer: ITeenvaSteerQueue;
}

export interface ITeenvaRunResult {
	readonly stopReason: string;
	readonly stopDetail?: string;
	readonly messages: ITeenvaMessage[];
	readonly finalText?: string;
}

export interface ITeenvaRuntime {
	runAgent(options: ITeenvaRunOptions): Promise<ITeenvaRunResult>;
	loadKnowledge(): Promise<void>;
	needsBrowserTools(prompt: string): boolean;
	teenvaProfile(profile: { id: string; vision: boolean; maxInputTokens?: number; maxOutputTokens?: number }): unknown;
	readonly DiskHost: new (root: string, extraRoots?: readonly string[]) => ITeenvaDiskHost;
	readonly workspaceSessionsDir?: (root: string) => string;
	readonly SteerQueue: new () => ITeenvaSteerQueue;
	readonly ModelError: new (message: string, kind: 'retryable' | 'auth' | 'overflow' | 'fatal') => Error;
}

export interface ITeenvaRuntimeLoader {
	load(): Promise<ITeenvaRuntime>;
}

/** Folder of the built-in Teenva extension and the agent file its build writes. */
const RUNTIME_FILE = ['teenva-agent', 'dist', 'teenvaAgentRuntime.js'];

export class TeenvaRuntimeLoader implements ITeenvaRuntimeLoader {

	private _runtime: Promise<ITeenvaRuntime> | undefined;

	constructor(@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService) { }

	load(): Promise<ITeenvaRuntime> {
		this._runtime ??= this._load().catch(error => {
			this._runtime = undefined;
			throw error;
		});
		return this._runtime;
	}

	private async _load(): Promise<ITeenvaRuntime> {
		const file = join(this._environmentService.builtinExtensionsPath, ...RUNTIME_FILE);
		const runtime = createRequire(import.meta.url)(file) as ITeenvaRuntime;
		// The agent also works without its built-in lessons.
		await runtime.loadKnowledge().catch(() => undefined);
		return runtime;
	}
}
