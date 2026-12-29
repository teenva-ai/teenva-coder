import type { HookHandler } from './hooks.ts';
import type { PlatformInfo } from './platform-info.ts';
import type { SearchIndex } from './search-index.ts';
import type { SteerQueue } from './steer.ts';
import type { SubagentProfile, SubagentRegistry } from './subagents.ts';
import type { ToolResultCache } from './tool-cache.ts';

export type AgentMode = 'ask' | 'plan' | 'agent' | 'debug';

export type StopReason =
	| 'finish'
	| 'plan'
	| 'model_stop'
	| 'aborted'
	| 'loop_detected'
	| 'mistake_limit'
	| 'output_limit'
	| 'auth'
	| 'filtered'
	| 'max_turns'
	| 'error';

export type ModelErrorKind = 'retryable' | 'auth' | 'overflow' | 'filtered' | 'fatal';

export class ModelError extends Error {
	readonly kind: ModelErrorKind;
	readonly status: number | undefined;
	/** Raw `Retry-After` header when the provider sent one. */
	readonly retryAfter?: string;

	constructor(message: string, kind: ModelErrorKind, status?: number, retryAfter?: string) {
		super(message);
		this.name = 'ModelError';
		this.kind = kind;
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

export interface MessageImage {
	mediaType: string;
	base64: string;
}

export interface Message {
	role: 'user' | 'assistant' | 'tool';
	content: string;
	name?: string;
	toolCallId?: string;
	/** Present on assistant messages that requested tools. Required to replay the turn to a chat-completions API. */
	toolCalls?: ToolCall[];
	/** The model's own reasoning for this assistant message, when it is sent back to it on the next step. */
	reasoning?: string;
	/** Image bytes for the vision model. The session log does not store these. */
	images?: MessageImage[];
}

export interface ToolDefinition {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	/** Tools of the host: false means it can change something, so helpers that only read do not get it. */
	readOnly?: boolean;
}

export interface ToolCall {
	id: string;
	name: string;
	input: unknown;
}

export interface ModelRequest {
	system: string;
	messages: Message[];
	tools: ToolDefinition[];
	modelId: string;
	/** Parent requests use `parent`. Subagents use their profile so a stub can tell them apart. */
	profile: 'parent' | SubagentProfile;
	/** `summarize` writes the session summary and must not run tools. */
	purpose?: 'turn' | 'summarize';
	/** Caps a summary. Ordinary turns omit this and leave the reply cap to the server. */
	maxOutputTokens?: number;
	/** Aborts the in-flight completion. A partial tool call is discarded. */
	signal?: AbortSignal;
	/** Whether the model should think before this step. Absent leaves it to the server. */
	reasoning?: 'on' | 'off';
	/** Assistant text as it arrives. Tool-call arguments are not streamed. */
	onTextDelta?: (delta: string) => void;
	/** The platform the system prompt describes. A model client may send it as request metadata. */
	platform?: PlatformInfo;
}

export interface ModelResponse {
	text?: string;
	/** The reasoning before the reply, when the provider sent it. */
	reasoning?: string;
	toolCalls?: ToolCall[];
	hitOutputLimit?: boolean;
	inputTokens?: number;
	/** Completion tokens when the provider reported them. */
	completionTokens?: number;
	/** Cached prompt tokens when the provider reported them. */
	cachedTokens?: number;
	/** Lessons the backend injected on this Coder completion. */
	lessons?: import('./lesson-guard.ts').InjectedLesson[];
}

export interface AgentModel {
	complete(request: ModelRequest): Promise<ModelResponse>;
}

export interface Diagnostic {
	path: string;
	message: string;
}

export interface CommandResult {
	exitCode: number;
	output: string;
	sessionId?: string;
}

export interface BrowserRequest {
	action: 'open' | 'snapshot' | 'click' | 'type' | 'navigate' | 'screenshot' | 'a11y_audit';
	url?: string;
	selector?: string;
	text?: string;
	/** Screenshot viewport (5.4.F3). */
	viewport?: { width: number; height: number };
	/** axe-core tags for `a11y_audit`. */
	tags?: string[];
}

export interface BrowserResult {
	output: string;
	image?: MessageImage;
}

export interface TeenvaHost {
	workspaceRoot: string;
	/** Folders outside the workspace that the user allowed. Checkpoints do not cover them. */
	extraRoots?: readonly string[];
	readFile(path: string): Promise<string>;
	/** Raw file bytes. Image reads use this instead of UTF-8 text. */
	readBytes?(path: string): Promise<Uint8Array>;
	writeFile(path: string, content: string): Promise<void>;
	/** Binary write for speech audio. Text writes stay on writeFile. */
	writeBytes?(path: string, bytes: Uint8Array): Promise<void>;
	fileExists(path: string): Promise<boolean>;
	listFiles(): Promise<Array<{ path: string; content: string }>>;
	/** Paths of all files, also binary ones, without reading them. Absent hosts use `listFiles`. */
	listPaths?(): Promise<string[]>;
	search(input: { query: string; glob?: string; path?: string }): Promise<string>;
	/** `toolCallId` names the tool call the command belongs to. The host uses it to report output while the command runs. */
	runCommand(command: string, cwd: string, options?: { timeoutMs?: number; background?: boolean; toolCallId?: string }): Promise<CommandResult>;
	readTerminal?(sessionId: string): Promise<{ running: boolean; output: string } | undefined>;
	killTerminal?(sessionId: string): Promise<string | undefined>;
	/** Runs one program with an argument list. Forge tools use this so titles and paths are not shell text. */
	runArgv?(file: string, args: string[], cwd: string, options?: { timeoutMs?: number }): Promise<{ exitCode: number; output: string }>;
	/** Workspace-relative files that import `file`, from the code index. Absent hosts make run_tests scan imports itself. */
	importersOf?(file: string): Promise<string[] | undefined>;
	checkpoint(): Promise<string>;
	restore(checkpointId: string): Promise<void>;
	deleteFile(path: string): Promise<void>;
	getDiagnostics?(): Promise<Diagnostic[]>;
	/** Isolated checkout for one attempt. Absent hosts cannot run best_of_n. */
	createWorktree?(label: string): Promise<TeenvaHost>;
	removeWorktree?(host: TeenvaHost): Promise<void>;
	/** Local browser. Ask and plan call snapshot only. */
	browser?(request: BrowserRequest): Promise<BrowserResult>;
	/** Tools from MCP servers the editor has enabled, such as Figma. */
	listMcpTools?(): Promise<ToolDefinition[]>;
	/** Runs one of those tools. The editor connects the server and applies its approval. */
	callMcpTool?(name: string, input: unknown): Promise<{ output: string; images?: MessageImage[] }>;
	/** The platform `runCommand` runs on. Absent means the runtime detects the local one. */
	platform?: PlatformInfo;
}

export interface Skill {
	name: string;
	description: string;
	body: string;
	/** Display path of the file it was read from. Unset for a skill from the server catalogue. */
	source?: string;
	/** When true, `load_skill` works only if the user invoked `/name`. */
	userInvokedOnly?: boolean;
}

/** A rule that is attached to a tool result when the tool touches a matching path. */
export interface GlobRule {
	source: string;
	globs: string[];
	body: string;
}

/** Evidence the runtime checks against the workspace. A summary does not complete a goal. */
export interface GoalCheck {
	id: string;
	requirement: string;
	path: string;
	contains?: string;
}

export interface Goal {
	objective: string;
	checks: GoalCheck[];
}

export interface ModelProfile {
	id: string;
	vision: boolean;
	maxInputTokens: number;
	maxOutputTokens: number;
}

/** An agent the user wrote. It adds instructions and may limit the tools. */
export interface CustomAgent {
	name: string;
	instructions: string;
	/** Names of built-in and MCP tools. Absent means all tools. The mode limits stay on top, and the tools the loop itself needs are always kept. */
	tools?: string[];
}

export interface RunOptions {
	/** Overrides the host and the local detection. */
	platform?: PlatformInfo;
	model: AgentModel;
	host: TeenvaHost;
	profile: ModelProfile;
	mode?: AgentMode;
	userMessage?: string;
	/** Images attached to `userMessage`. */
	userImages?: MessageImage[];
	initialMessages?: Message[];
	skills?: Skill[];
	invokedSkills?: string[];
	rules?: string[];
	customAgent?: CustomAgent;
	repoMap?: string;
	/** Path-scoped rules. The runtime appends a match to the tool result. */
	globRules?: GlobRule[];
	/** Shared with subagents so a cached tool result can be read later in the same run. */
	toolResultCache?: ToolResultCache;
	ignoreLints?: boolean;
	/** Send the model its own earlier reasoning of this run with each step. Default false. */
	replayReasoning?: boolean;
	/** `flow` picks per step whether the model thinks (`reasoning-flow.ts`). `on` and `off` force it. Default: the server decides. */
	reasoning?: 'flow' | 'on' | 'off';
	maxTurns?: number;
	subagentModels?: string[];
	exploreModelId?: string;
	backoff?: (attempt: number, retryAfter?: string) => Promise<void>;
	/**
	 * Asked before a delete, a non-allowlisted command, and `ask_user`.
	 * The editor renders this in the chat approval UI. The runtime decides when to ask.
	 */
	approve?: (action: string) => Promise<boolean>;
	/** Shows the questions of `ask_user` and returns the answers. Without it `approve` shows the first question as yes or no. */
	askUser?: (questions: UserQuestion[]) => Promise<string>;
	/** Team policy. The runtime calls this around tools, reads, edits, and subagents. */
	hook?: HookHandler;
	/** Tool names whose `tool_call` hook fails closed when the hook throws. */
	requiredHookTools?: string[];
	/** Stays armed until every check matches a file in the workspace. */
	goal?: Goal;
	/** Chat API origin, without `/chat/completions`. Voice, OCR, and web tools call it. */
	remote?: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch };
	/** Chunk index. Semantic search runs only when `trustworthy` is true. */
	searchIndex?: SearchIndex;
	/** Fired around each tool call so the editor can show it while the run is in progress. */
	onTool?: (event: ToolEvent) => void;
	/** Assistant text from a model turn, before the run has finished. */
	onAssistantText?: (text: string) => void;
	/** Assistant text as the stream arrives. The full turn is still passed to onAssistantText. */
	onAssistantDelta?: (delta: string) => void;
	/** Internal: subagent runs do not see the parent transcript. */
	agentProfile?: 'parent' | SubagentProfile;
	isChild?: boolean;
	/** Re-entering the same root is allowed. A different id is refused. */
	sessionId?: string;
	/** History file id. Children use their own so they do not overwrite the parent transcript. */
	sessionLogId?: string;
	/** Checked between turns and before the next tool. Does not cancel the tool already running. */
	aborted?: () => boolean;
	/** User notes delivered at the next tool boundary. */
	steer?: SteerQueue;
	subagents?: SubagentRegistry;
	/** Headless harness only: offers read_files/edit/delete_file/run_terminal. The editor uses Copilot's tools. */
	harnessTools?: boolean;
	/** Engineering gates (read before edit, verify, requirements, review, plan quality). All on by default. */
	guards?: import('./finish-guard.ts').RuntimeGuardOptions;
	/** Teenva knowledge base injection (`knowledge/session.ts`). Without a registered service nothing changes, whatever the mode. */
	knowledge?: {
		/** `on` (default), `digest-only` or `off`. Same meaning as the editor setting `teenva.agent.knowledgeInjection`. */
		mode?: import('./knowledge/protocol.ts').KnowledgeInjectionMode;
		/** Overrides the service registered with `setKnowledgeService` / `setKnowledgeServiceFactory`. Tests pass a fake. */
		service?: import('./knowledge/api.ts').KnowledgeService;
	};
}

export interface UserQuestion {
	id: string;
	prompt: string;
	options: string[];
}

export interface ToolEvent {
	id: string;
	name: string;
	input: unknown;
	phase: 'start' | 'end';
	success?: boolean;
	output?: string;
}

export interface RunResult {
	stopReason: StopReason;
	stopDetail?: string;
	messages: Message[];
	finalText?: string;
	checkpointId?: string;
	/** Stable id for `.teenva/sessions/<id>.jsonl`. The editor sends it back on the next turn. */
	sessionId?: string;
	/** Did the last build, type check or `get_errors` pass at the end of the run? `null` when unknown (no check, or an edit after it). Absent when tracking is off. */
	buildOk?: boolean | null;
	/** What that check was: `build`, `typecheck`, `diagnostics` or `test`. */
	buildKind?: string;
	/** Knowledge counters of this run. Absent when no knowledge session was active. */
	knowledge?: { shownRules: number; checklistShown: number; attaches: number; detectorFindings: number; turnBlocks: number };
}

export interface ToolOutcome {
	output: string;
	success: boolean;
	/** A successful finish, plan, or review ends the run. */
	endRun?: boolean;
	/** Workspace paths the tool read or changed. Used to attach glob rules. */
	paths?: string[];
	/** Shown to the vision model. Not written into the session log. */
	images?: MessageImage[];
}
