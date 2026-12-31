/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { appendFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Raw } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { ChatFetchResponseType, ChatLocation, ChatResponse, RESPONSE_CONTAINED_NO_CHOICES } from '../../platform/chat/common/commonTypes';
import { getTextPart, toTextPart } from '../../platform/chat/common/globalStringUtils';
import { rawPartAsThinkingData } from '../../platform/endpoint/common/thinkingDataContainer';
import type { IChatEndpoint } from '../../platform/networking/common/networking';
import {
	compactionBudget,
	estimateTokens,
	fallbackSummary,
	holdsRequest,
	INPUT_WINDOW,
	isSessionSummary,
	parseCompactCommand,
	partitionForRebuild,
	partitionTranscript,
	serializeSessionLog,
	sessionLogPath,
	sessionLogRelative,
	sessionSummaryMessage,
	messageChars,
	summaryTranscript,
} from '../../../../../teenva-agent/src/compaction.ts';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { matchingGlobRules } from '../../../../../teenva-agent/src/context.ts';
import { consultHook, type HookEvent, type HookHandler } from '../../../../../teenva-agent/src/hooks.ts';
import { claimSession, releaseSession } from '../../../../../teenva-agent/src/isolation.ts';
import { createLoopDetectionState, inspectRepeatedCall, type LoopDetectionState } from '../../../../../teenva-agent/src/loop-detection.ts';
import { UNREADABLE_CALL } from '../../../../../teenva-agent/src/chat-completions.ts';
import { BROKEN_REPLY_NUDGE, EMPTY_TURN_NUDGE, OUTPUT_LIMIT_NUDGE } from '../../../../../teenva-agent/src/prompt.ts';
import { findProjectChecks, projectCheckHint, testCommandText } from '../../../../../teenva-agent/src/project-checks.ts';
import { DiskHost } from '../../../../../teenva-agent/src/disk-host.ts';
import { missingNamesNote } from '../../../../../teenva-agent/src/missing-names.ts';
import { FixChecks, findLogFiles } from '../../../../../teenva-agent/src/fix-checks.ts';
import { DocCheck } from '../../../../../teenva-agent/src/doc-check.ts';
import { REPEAT_LIMIT, REPEAT_WARNINGS, type TurnStep } from '../../../../../teenva-agent/src/repeat-guard.ts';
import { CLEAR_AT, minClearTokens } from '../../../../../teenva-agent/src/agent-memory/clearing.ts';
import { REMEMBER_TASK_TOOL, REMEMBER_TASK_TOOL_NAME, type MemoryMetrics, type MemorySession } from '../../../../../teenva-agent/src/agent-memory/session.ts';
import { relativePath } from '../../../../../teenva-agent/src/agent-memory/text.ts';
import { TurnOutputs } from '../../../../../teenva-agent/src/agent-memory/store.ts';
import { agentMemoryFor, enforceAgentMemory, idleAgentMemory, refreshAgentMemoryFile, restoreAgentMemory, saveAgentMemory, setAgentMemoryExclusion } from './agentMemoryHost';
import { isReadOrSearchTool, READ_SEARCH_PER_REPLY, READ_SEARCH_SKIPPED, identicalReadSearch } from '../../../../../teenva-agent/src/reply-limits.ts';
import { subagentHandoff, subagentHandoffText, subagentMemoryKey, subagentTaskFallback } from '../../../../../teenva-agent/src/subagent-memory.ts';
import { takeLargeToolResult } from './largeToolResults';
import { rememberTurnSteps } from './repeatGuard';
import { FAILED_CHECK_NOTE, ProgressWatch, asksForFix } from '../../../../../teenva-agent/src/work-habits.ts';
import { FRESH_REVIEW_SYSTEM, FRESH_REVIEW_TOOLS, freshReviewFindings, freshReviewNudge, freshReviewPrompt } from '../../../../../teenva-agent/src/fresh-review.ts';
import { isTestPath } from '../../../../../teenva-agent/src/test-tool.ts';
import { ReasoningFlow, type StepReasoning } from '../../../../../teenva-agent/src/reasoning-flow.ts';
import { redactSecrets } from '../../../../../teenva-agent/src/secrets.ts';
import { ToolResultCache, type OutputStore } from '../../../../../teenva-agent/src/tool-cache.ts';
import type { GlobRule, Message } from '../../../../../teenva-agent/src/types.ts';
import { CHECK_TOOL_NAMES, VerificationTracker, canonicalToolName, contentState, isEditOrCheck, isReadTool, readFileStates, sessionReadLedger, type FileStates } from '../../../../../teenva-agent/src/verification.ts';
import { ContextUsageTracker, appendContextUsageSample, contextUsageEnabled } from '../../../../../teenva-agent/src/code-index/context-usage.ts';
import { reportContextUsageRemote } from './codeIndexSync';
import { isBackendQueryId, takePendingRetrievals } from './contextUsageBridge';
import { recordTerminalWrites, recordToolWrite } from '../../../../../teenva-agent/src/script-ledger.ts';
import { agentStopChecksEnabled, codingAgentGuardOptions, componentReuseGuardEnabled, independentReviewEnabled, repeatGuardEnabled, scriptScanEnabled, workHabitsEnabled } from './codingAgentGuardSettings';
import { beginLessonTurn, currentLessonGuard } from '../../../../../teenva-agent/src/lesson-guard.ts';
import { catalogFromIndex, newComponentFromWrite, newFilesFromToolCall, reuseNudge, type CatalogEntry } from '../../../../../teenva-agent/src/components.ts';
import { sessionScriptLedger } from './scriptLedger';
import { toolBoundaryReason } from '../../../../../teenva-agent/src/workspace-boundary.ts';
import {
	CODING_AGENT_SUMMARY_MAX_TOKENS,
	codingAgentSummaryPrompt,
	codingAgentSummarySystem,
	codingAgentMessagesToSummarize,
	codingAgentShouldCompact,
	codingAgentTailTokens,
	todosFromCalls,
	workspaceSnapshotFromMessages,
} from './codingAgentCompaction';
import { rebuildWorkspaceNow } from './codingAgentContextPrompt';
import { beginCheckpoint, persistCheckpoint, recordTerminalRun } from './checkpointLedger';
import { allowOutsideWorkspace } from './copilotLoopSetting';
import { codingAgentReadOnlyBlock, CoreToolSet, LOAD_TOOLS_NAME, type LoadToolsDefinition } from './codingAgentToolTrim';
import { isResearchSubagentCall, researchSubagentBlock } from '../../../../../teenva-agent/src/subagent-budget.ts';
import { noteChatModeName } from './extraTools/support';
import { ErrorBaseline } from './codingAgentErrorBaseline';
import { TurnDiff } from './codingAgentTurnDiff';
import { knowledgeAfterTool, knowledgeCounters } from './knowledgeSession';
import { observeBackendToolResult } from './teenvaBackend';
import { publishTurnMetrics } from './sessionStatusBus';
import { teenvaReasoningFlow, teenvaReplaysReasoning } from './teenvaSettings';
import { buildMetricsFields, type MetricsLine } from '../../../../../teenva-agent/src/turn-timing.ts';
import { loadTeenvaWorkspaceContext } from './workspaceContext';
import { createWorkspaceHook } from './workspaceHooks';
import { isLoopNote, withoutLoopNotes, withoutTurnContext } from '../../../../../teenva-agent/src/stable-prompt.ts';
import { helperTurnMetadata, messageTurnContext, type StablePrompt } from './stablePrompt';
import { activityTarget, appendActivity, cleanupActivityLogs, hashesFromFiles, researchToolsOnly, sessionMetricsPath, withShortToolDescriptions } from '../../../../../teenva-agent/src/index.ts';
import { markPlanLeftover } from './teenvaBackendFlows';

export { EMPTY_TURN_NUDGE, OUTPUT_LIMIT_NUDGE };

/** True when a successful model turn had no tool calls and no visible assistant text. */
export function isEmptyAgentTurn(toolCallCount: number, responseText: string | undefined): boolean {
	return toolCallCount === 0 && !(responseText ?? '').trim();
}

/** Tool the model calls to page a result kept by {@link ToolResultCache}. */
export const CACHED_OUTPUT_TOOL_NAME = 'read_cached_output';

const CONSECUTIVE_TOOL_FAILURES = 6;

/** Larger files are compared by size and modified time instead of by content. */
const MAX_HASHED_FILE_BYTES = 5_000_000;

/** A change of more code files than this gets the independent review. */
const REVIEW_ABOVE_FILES = 3;

/** The error check can fire again after a fix, so the turn needs its own limit. */
const MAX_STOP_CHECK_NUDGES = 2;

const EDIT_LANDING_WAIT_MS = 2_000;
const EDIT_LANDING_STEP_MS = 50;

export const CACHED_OUTPUT_TOOL = {
	name: CACHED_OUTPUT_TOOL_NAME,
	description: 'Read the rest of a tool result that was cached. Use the id from the line that says "cached as". Pass offset to continue. Do not re-run the original tool just to see the truncated part.',
	inputSchema: {
		type: 'object',
		properties: {
			id: { type: 'string', description: 'The id from the cached-as line.' },
			offset: { type: 'integer', description: 'Character offset to continue from. Omit to read the first page after the preview.' },
		},
		required: ['id'],
	},
};

const CONTEXT_OVERFLOW = /context_length_exceeded|context length|context size|maximum context|too many tokens|context window|exceeds the available context/i;

const OVERFLOW_STOP = 'The request still does not fit after compaction. A tool result is refilling the window. Re-read the session history file named in the summary instead of sending the same payload again.';

export interface CodingAgentToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: string;
	readonly isEdit: boolean;
	readonly isRead?: boolean;
	readonly isSubagent?: boolean;
}

/** Read-only tools for the independent review. */
export interface ReviewTools {
	readonly definitions: ReadonlyArray<{ readonly name: string; readonly description: string; readonly inputSchema: Record<string, unknown> }>;
	run(name: string, args: string): Promise<string>;
}

/** What the loop knows about the turn when the model stops. */
export interface AgentStopFacts {
	readonly prompt: string;
	readonly requestId: string;
	/** Assistant text of each round of this turn, oldest first. The last one is the final answer. */
	readonly assistantTexts: readonly string[];
	readonly toolCalls: ReadonlyArray<{ readonly name: string; readonly arguments: string }>;
	/** Asks the model with fresh context and only the given tools. Undefined when it failed or took too long. */
	readonly askReviewer?: (system: string, prompt: string, tools: ReviewTools) => Promise<string | undefined>;
	/** True for a file that is excluded from chat. */
	readonly isIgnored?: (file: string) => Promise<boolean>;
}

export interface CodingAgentToolDecision {
	readonly blockMessage?: string;
	readonly stopTurn?: boolean;
	/** Short label written to the metrics line when `stopTurn` is set. */
	readonly stopReason?: string;
	/** Claim refusals are shown in the chat stream as well as returned to the model. */
	readonly surface?: boolean;
	/** One of our own edit checks held the call back. Several of these in one reply count as one failure. */
	readonly heldBack?: boolean;
	/** A lesson refusal. It goes back to the model and does not count toward the consecutive-failure stop. */
	readonly lessonRefusal?: boolean;
}

export interface CodingAgentSettledToolResult {
	readonly text: string;
	readonly stopMessage?: string;
}

export interface CodingAgentToolResultNotes {
	readonly prefix: string;
	readonly suffix: string;
}

export function redactCodingAgentToolText(text: string): string {
	return redactSecrets(text);
}

export function isCodingAgentContextOverflow(response: ChatResponse): boolean {
	if (response.type !== ChatFetchResponseType.BadRequest && response.type !== ChatFetchResponseType.Failed) {
		return false;
	}
	const haystack = `${response.reason ?? ''}\n${'reasonDetail' in response ? response.reasonDetail ?? '' : ''}`;
	return CONTEXT_OVERFLOW.test(haystack);
}

export function codingAgentOverflowStop(response: ChatResponse): ChatResponse {
	const requestId = 'requestId' in response ? response.requestId : '';
	const serverRequestId = 'serverRequestId' in response ? response.serverRequestId : undefined;
	return {
		type: ChatFetchResponseType.Failed,
		reason: OVERFLOW_STOP,
		requestId,
		serverRequestId,
	};
}

/** First workspace folder, preferring one that contains `hint` when the turn has a file path. */
export function codingAgentWorkspaceRoot(hint?: string): string | undefined {
	const folders = vscode.workspace?.workspaceFolders;
	if (!folders?.length) {
		return undefined;
	}
	if (hint) {
		const match = folders.find(folder => hint === folder.uri.fsPath || hint.startsWith(`${folder.uri.fsPath}/`) || hint.startsWith(`${folder.uri.fsPath}\\`));
		if (match) {
			return match.uri.fsPath;
		}
	}
	return folders[0].uri.fsPath;
}

/** Every open workspace folder, with `primary` first so relative paths resolve against it. */
export function codingAgentWorkspaceRoots(primary?: string): string[] {
	const folders = (vscode.workspace?.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
	if (!primary) {
		return folders;
	}
	return [primary, ...folders.filter(folder => folder !== primary)];
}

export function createCodingAgentTurn(sessionId: string, workspaceHint: string | undefined, log: (line: string) => void, memorySessionId?: string): CodingAgentTurn {
	return new CodingAgentTurn(sessionId, workspaceHint, log, memorySessionId);
}

/**
 * Per-turn coding-agent policies. The Copilot loop calls these only when
 * `useCopilotAgentLoop()` is on. State (loop detection, session claim, archive)
 * lives for that one turn.
 */
export class CodingAgentTurn {
	private readonly loop: LoopDetectionState = createLoopDetectionState();
	private readonly warnings = new Map<string, string>();
	/** Files whose component-reuse warning was already shown. The same create passes on the second attempt. */
	private readonly reuseShown = new Set<string>();
	private readonly prefixes = new Map<string, string>();
	private hook: HookHandler | undefined;
	private hookReady = false;
	private hookFailed = false;
	private claimedRoot: string | undefined;
	private readonly docCheck = new DocCheck();
	private tailAttempt = 0;
	/** The loop renders the whole history for every request. This stands in for the part that was already compacted. */
	private compacted: CompactedHistory | undefined;
	/** The last prompt as the loop rendered it, before `compacted` was put in. */
	private rendered: Raw.ChatMessage[] = [];
	/** `prompt_tokens` of the last request, and the tool calls that request covered. */
	private promptUsage: { readonly tokens: number; readonly calls: ReadonlySet<string> } | undefined;
	/** Characters per token from the last measured request. Kept across a compaction. */
	private charsPerToken: number | undefined;
	private didOverflowRetry = false;
	private archive: Message[] = [];
	private readonly workspaceRoot: string | undefined;
	private consecutiveFailures = 0;
	private heldBackCounted = false;
	private checkpointId: string | undefined;
	private readonly cache = new ToolResultCache();
	/** Code index, filled asynchronously so the signature gate can use defs/refs (P0-C.3.F2). */
	private codeIndex: { intel: { definitions(name: string, fromPath?: string, limit?: number): Array<{ path: string }>; references(name: string, fromPath?: string, limit?: number): { references: Array<{ path: string }>; definitionFiles: string[] } } } | undefined;
	/** Whether the model checked its own work: edits, checks, re-reads. One per turn. */
	private readonly verification: VerificationTracker;
	/** Errors each file had before this turn first edited it. */
	private readonly errorBaseline = new ErrorBaseline();
	/** File contents from before this turn first edited them. For the independent review and the quality check. */
	private readonly turnDiff = new TurnDiff();
	private independentReviewRan = false;
	private reviewMs: number | undefined;
	private stopCheckNudges = 0;
	private lastReportedErrors = '';
	private readonly progress = new ProgressWatch();
	private fixChecks: FixChecks | undefined;
	private logsNamed = false;
	private turnPrompt = '';
	private readonly reasoningFlow = new ReasoningFlow();
	private stepReasoning: StepReasoning;
	/** The loop just asked the model to continue, so the next step has something to reconsider. */
	private nudged = false;
	/** Content states from just before a read or edit ran, keyed by call id. */
	private readonly statesBefore = new Map<string, FileStates>();
	/** Full redacted tool text, keyed by the call id the session archive stores. The model transcript keeps the preview. */
	private fullToolText: OutputStore = new Map<string, string>();
	private turnOutputs: TurnOutputs | undefined;
	private globRules: GlobRule[] | undefined;
	private globRulesLoaded = false;
	private agentStarted = false;
	private promptSubmitted = false;
	private promptNote = '';
	private readonly subagentsStarted = new Set<string>();
	private compactionCount = 0;
	private lastTokenEstimate = 0;
	/** Share of retrieved files the turn later read, edited or cited. Written to the workspace context-usage log at the end of the turn. */
	private readonly contextUsage: ContextUsageTracker | undefined;
	private contextUsageFlushed = false;
	/** Chat mode for this turn. Ask and Plan refuse write tools even if the model calls one. */
	private modeName: string | undefined;
	/** Research subagents (`runSubagent` with no agent name) started in this turn. */
	private researchSubagents = 0;
	/** The chat's working memory. Only the main agent of a chat uses it. */
	private memory: MemorySession | undefined;
	private memoryReady: Promise<void> | undefined;
	private memoryStart: MemoryMetrics | undefined;
	private memoryObserved = false;
	private memoryBytes = 0;
	/** Old tool results replaced by a short reference, by call id. */
	private readonly cleared = new Map<string, string>();
	private readonly clearedReasoning = new Set<string>();
	private clearedAtStep = -100;
	private coreTools: CoreToolSet | undefined;
	private readonly usedTools = new Set<string>();
	private stable: StablePrompt | undefined;
	private lateAdopted = 0;
	private lastTurnKind: 'end' | 'abort' | 'error' = 'end';
	private research = false;
	private agentLabel = 'main';
	private activityCleaned = false;

	constructor(
		private readonly sessionId: string,
		workspaceHint: string | undefined,
		private readonly log: (line: string) => void,
		private readonly memorySessionId = sessionId,
	) {
		this.workspaceRoot = codingAgentWorkspaceRoot(workspaceHint);
		this.verification = new VerificationTracker({
			...codingAgentGuardOptions(),
			lookupTool: 'grep_search or find_references',
			symbolLocations: symbol => this.symbolLocationsFromIndex(symbol),
			root: this.workspaceRoot,
			reads: memorySessionId ? sessionReadLedger(`${this.workspaceRoot ?? ''}\n${memorySessionId}`) : undefined,
		});
		this.contextUsage = contextUsageEnabled() ? new ContextUsageTracker({ workspaceRoot: this.workspaceRoot }) : undefined;
		this.primeCodeIndex();
	}

	/** Record the chat mode before tools run. */
	setTurnMode(modeName: string | undefined): void {
		this.modeName = modeName;
		noteChatModeName(modeName);
	}

	setResearch(research: boolean, agentLabel = research ? 'research' : 'main'): void {
		this.research = research;
		this.agentLabel = agentLabel;
	}

	/** The user's request. It decides which checks a fix gets. Only the first call counts. */
	setTurnPrompt(prompt: string, withMemory = true): void {
		this.turnPrompt ||= prompt;
		this.fixChecks ??= new FixChecks(prompt);
		if (!withMemory) {
			this.memoryReady ??= Promise.resolve();
		}
		if (!this.memoryReady) {
			this.memory = agentMemoryFor(this.workspaceRoot, this.memorySessionId);
			const memory = this.memory;
			const store = memory?.workspace.store;
			if (store) {
				const turn = `${this.memorySessionId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
				this.cache.use(new TurnOutputs(store, turn, 'cache'));
				this.turnOutputs = new TurnOutputs(store, turn, 'full');
				this.fullToolText = this.turnOutputs;
			}
			this.memoryReady = memory ? (async () => {
				await restoreAgentMemory(memory, this.memorySessionId);
				memory.previewChars = 8 * 1024;
				memory.forgetWorkingCode();
				memory.task.begin(parseCompactCommand(prompt) ? '' : prompt);
				this.memoryStart = { ...memory.metrics };
			})() : Promise.resolve();
		}
	}

	/** Files excluded from chat stay out of the working memory. */
	setMemoryExclusion(hidden: (file: string) => Promise<boolean>): void {
		if (this.memory && this.workspaceRoot) {
			setAgentMemoryExclusion(this.workspaceRoot, hidden);
		}
	}

	get promptSet(): boolean {
		return this.memoryReady !== undefined;
	}

	/** The fixed prompt of this turn. Without it the prompt is handled as before. */
	useStablePrompt(stable: StablePrompt): void {
		this.stable = stable;
	}

	keepTool(name: string): void {
		this.usedTools.add(name);
	}

	get hasMemory(): boolean {
		return this.memory !== undefined;
	}

	/** The tools to send: the core set, the loaded ones and the memory tool. */
	toolsForRequest<T extends { name: string; description: string; inputSchema?: unknown }>(tools: readonly T[]): Array<T | LoadToolsDefinition> {
		const shortened = withShortToolDescriptions([...tools]);
		if (this.research) {
			const allowed = researchToolsOnly(shortened);
			if (this.memory && !allowed.some(tool => tool.name === REMEMBER_TASK_TOOL.name)) {
				allowed.push(REMEMBER_TASK_TOOL as T);
			}
			return allowed;
		}
		const all: Array<T | LoadToolsDefinition> = this.memory ? [...shortened, REMEMBER_TASK_TOOL] : [...shortened];
		if (!this.turnPrompt) {
			return all;
		}
		this.coreTools ??= new CoreToolSet();
		return this.coreTools.select(all, { prompt: this.turnPrompt, used: this.usedTools });
	}

	/** Answers a tool that the coding agent handles itself. Undefined for every other tool. */
	async ownToolResult(name: string, args: string): Promise<string | undefined> {
		if (name === REMEMBER_TASK_TOOL_NAME) {
			await this.memoryReady;
			return this.memory ? this.memory.remember(args) : 'The working memory is off.';
		}
		if (name === LOAD_TOOLS_NAME) {
			if (!this.coreTools) {
				return 'All tools are already loaded.';
			}
			const answer = this.coreTools.load(args);
			const loaded = this.coreTools.takeLoaded();
			if (loaded.length) {
				this.stable?.expectMiss(LOAD_TOOLS_NAME);
				this.log(`[CodingAgent] load_tools added ${loaded.join(', ')}; the next request reprocesses about ${this.promptUsage?.tokens ?? this.lastTokenEstimate} prompt tokens`);
			}
			return answer;
		}
		if (this.coreTools?.isHidden(name)) {
			this.stable?.expectMiss('hidden_tool_called');
		}
		this.usedTools.add(name);
		return undefined;
	}

	/** Runs a step of the working memory. A failure there never stops the turn. */
	private async withMemory<T>(work: (memory: MemorySession) => Promise<T> | T): Promise<T | undefined> {
		if (!this.memory) {
			return undefined;
		}
		try {
			await this.memoryReady;
			return await work(this.memory);
		} catch (err) {
			this.log(`[CodingAgent] memory failed: ${errorText(err)}`);
			return undefined;
		}
	}

	/** Open the workspace code index in the background for the defs/refs signature gate. */
	private primeCodeIndex(): void {
		const root = this.workspaceRoot;
		if (!root) {
			return;
		}
		void import('./workspaceSearchIndex').then(({ ensureWorkspaceCodeIndex }) =>
			ensureWorkspaceCodeIndex(root).then(store => {
				this.codeIndex = store;
			}).catch(() => undefined),
		);
	}

	/** Defs and callers from the index, or undefined when the index is not ready. */
	private symbolLocationsFromIndex(symbol: string): { definitionFiles: string[]; callerFiles: string[] } | undefined {
		const intel = this.codeIndex?.intel;
		if (!intel) {
			return undefined;
		}
		const definitionFiles = [...new Set(intel.definitions(symbol, '', 10).map(hit => hit.path))];
		const defSet = new Set(definitionFiles);
		const callerFiles = [...new Set(intel.references(symbol, '', 60).references.map(hit => hit.path).filter(path => !defSet.has(path)))];
		if (definitionFiles.length === 0 && callerFiles.length === 0) {
			return undefined;
		}
		return { definitionFiles, callerFiles };
	}

	/**
	 * Repeated-call check, tool_call hook, and the one-writer claim.
	 * A hard verdict or a blocking hook seeds `blockMessage` so the tool does not run.
	 */
	async decideToolCall(call: CodingAgentToolCall): Promise<CodingAgentToolDecision> {
		const reply = this.replyReadDecision(call.name, call.arguments);
		if (reply) {
			return { blockMessage: reply.blockMessage, stopTurn: reply.stopTurn, surface: !!reply.stopTurn };
		}
		const parsed = parseToolInput(call.arguments);
		let verdict = inspectRepeatedCall(this.loop, call.name, parsed.input);
		// The repeat guard warns the model and ends the turn itself. This is the net for models that do not go through it.
		if (repeatGuardEnabled() && this.loop.consecutiveIdenticalCount <= REPEAT_LIMIT + REPEAT_WARNINGS) {
			verdict = 'ok';
		}

		const lessonBlock = currentLessonGuard().beforeTool({ name: call.name, input: call.arguments });
		if (lessonBlock) {
			// A finished summary ends the turn as success. Every other lesson refusal goes back to the model and the turn continues.
			return {
				blockMessage: lessonBlock.message,
				stopTurn: !!lessonBlock.cleanStop,
				stopReason: lessonBlock.cleanStop ? 'summary_done' : undefined,
				surface: !lessonBlock.cleanStop,
				heldBack: !lessonBlock.cleanStop,
				lessonRefusal: !lessonBlock.cleanStop,
			};
		}

		if (verdict === 'hard') {
			return { blockMessage: `Stopped after ${this.loop.consecutiveIdenticalCount} identical ${call.name} calls.`, stopTurn: true, stopReason: 'loop_detected' };
		}

		const readOnly = codingAgentReadOnlyBlock(this.modeName, call.name);
		if (readOnly) {
			return { blockMessage: readOnly, surface: true };
		}

		const mode = agentModeFromChatMode(this.modeName);
		if ((mode === 'ask' || mode === 'plan') && /repo_intel$/i.test(call.name.trim())) {
			const kind = parsed.input && typeof parsed.input === 'object' ? (parsed.input as { kind?: unknown }).kind : undefined;
			if (typeof kind === 'string' && kind.toLowerCase() === 'database') {
				return { blockMessage: 'repo_intel database is not available in Ask or Plan mode. Use the schema kind, which reads the index.', surface: true };
			}
		}

		if (call.isSubagent && isResearchSubagentCall(call.name, call.arguments)) {
			const blocked = researchSubagentBlock(this.researchSubagents);
			if (blocked) {
				return { blockMessage: blocked, surface: true };
			}
			this.researchSubagents += 1;
		}

		// File writes must stay inside the open folders. Runs before hooks and the edit claim.
		// Shell commands are checked in the terminal tool itself (`terminalBoundaryBlock`), where the
		// terminal's real cwd is known. Judging them here would assume the cwd is the workspace root.
		if (!allowOutsideWorkspace() && !/run_?in_?terminal/i.test(call.name)) {
			const outside = toolBoundaryReason(codingAgentWorkspaceRoots(this.workspaceRoot), call.name, call.arguments);
			if (outside) {
				return { blockMessage: outside, surface: true };
			}
		}
		this.recordScriptWrite(call);

		// Edits on a file not read since it last changed, and another edit after two failed checks without looking.
		const tracked = this.verification.trackedFiles(call.name, call.arguments);
		const states = await this.fileStates(tracked);
		if (call.isEdit && tracked.length > 0) {
			const covered = await this.withMemory(async memory => {
				const answers = new Map<string, boolean>();
				for (const file of tracked) {
					const answer = await memory.editCovered(file, parsed.input);
					if (answer !== undefined) {
						answers.set(file, answer);
					}
				}
				return answers;
			});
			if (covered?.size) {
				this.verification.noteRanges(covered);
			}
		}
		const unverified = this.verification.beforeTool(call.name, call.arguments, states);
		if (unverified) {
			return { blockMessage: unverified, heldBack: true };
		}
		this.statesBefore.set(call.id, states);

		// A new component that looks like an existing one: block once, list the candidates.
		const reuse = await this.componentReuseBlock(call.name, parsed.input);
		if (reuse) {
			return { blockMessage: reuse, surface: true };
		}

		const decision = await this.fireHook('tool_call', {
			tool: call.name,
			input: parsed.input,
			command: parsed.command,
			path: parsed.path,
		}, true);
		if (!decision.proceed) {
			return { blockMessage: decision.note || `${call.name} was blocked by a hook` };
		}
		if (decision.note) {
			this.prefixes.set(call.id, decision.note);
		}

		if (call.isRead) {
			const read = await this.fireHook('beforeReadFile', {
				tool: call.name,
				path: parsed.path,
				input: parsed.input,
			}, false);
			if (!read.proceed) {
				return { blockMessage: read.note || 'beforeReadFile blocked the read' };
			}
			this.rememberPrefix(call.id, read.note);
		}

		if (call.isSubagent) {
			const start = await this.fireHook('subagentStart', {
				tool: call.name,
				input: parsed.input,
				path: parsed.path,
			}, false);
			if (!start.proceed) {
				return { blockMessage: start.note || 'subagentStart blocked the subagent' };
			}
			this.subagentsStarted.add(coreToolCallId(call.id));
			this.rememberPrefix(call.id, start.note);
		}

		if (call.isEdit) {
			const editedFiles = this.verification.trackedFiles(call.name, call.arguments).map(file => path.resolve(this.workspaceRoot ?? '', file));
			this.errorBaseline.remember(editedFiles);
			await this.turnDiff.remember(editedFiles);
			await this.withMemory(memory => memory.beforeTool(call.name, editedFiles));
			await this.checkpointBeforeFirstEdit(parsed);
			const refusal = this.claimForEdit();
			if (refusal) {
				const note = this.prefixes.get(call.id);
				return { blockMessage: note ? `${note}\n${refusal}` : refusal, surface: true };
			}
		}

		this.recordTerminalForCheckpoint(call, parsed);
		if (verdict === 'soft') {
			this.warnings.set(call.id, `Warning: ${call.name} was just called with the same arguments 3 times. Try a different approach.`);
		}
		this.noteContextUsage(call, parsed.input);
		return {};
	}

	/**
	 * `create_file` (or an `apply_patch` that adds a file) writing a component while the index holds a look-alike.
	 * Blocks once per file; fails open when there is no index, no catalog, the setting is off, or anything throws.
	 */
	private async componentReuseBlock(toolName: string, input: unknown): Promise<string | undefined> {
		try {
			if (!componentReuseGuardEnabled() || !this.workspaceRoot) {
				return undefined;
			}
			const created = newFilesFromToolCall(toolName, input);
			if (created.length === 0) {
				return undefined;
			}
			let catalog: readonly CatalogEntry[] | undefined;
			for (const file of created) {
				const relative = path.isAbsolute(file.path) ? path.relative(this.workspaceRoot, file.path).split(path.sep).join('/') : file.path.replace(/\\/g, '/');
				if (relative.startsWith('..') || this.reuseShown.has(relative)) {
					continue;
				}
				if (!newComponentFromWrite(relative, file.content)) {
					continue;
				}
				catalog ??= await componentCatalogProvider(this.workspaceRoot);
				const text = reuseNudge(relative, file.content, catalog);
				if (text) {
					this.reuseShown.add(relative);
					return text;
				}
			}
		} catch {
			// The check is advice. It must never stop a tool call.
		}
		return undefined;
	}

	private fileStates(files: readonly string[]): Promise<Map<string, string | undefined>> {
		return readFileStates(files, async file => {
			const absolute = path.resolve(this.workspaceRoot ?? '', file);
			const unsaved = (vscode.workspace?.textDocuments ?? []).find(document => document.isDirty && document.uri.scheme === 'file' && document.uri.fsPath === absolute);
			if (unsaved) {
				return contentState(unsaved.getText());
			}
			const notebook = (vscode.workspace?.notebookDocuments ?? []).find(document => document.uri.scheme === 'file' && document.uri.fsPath === absolute);
			if (notebook) {
				return contentState(notebook.getCells().map(cell => cell.document.getText()).join('\0'));
			}
			const info = await stat(absolute);
			return info.size > MAX_HASHED_FILE_BYTES ? `${info.size}:${info.mtimeMs}` : contentState((await readFile(absolute, 'utf8')).replace(/^\uFEFF/, ''));
		});
	}

	/**
	 * States to record for a finished call. A read keeps the state from before it ran. The edit tools return before the
	 * editor has applied their edit, so this waits until each file differs from before and has stopped changing. When that
	 * takes too long the old state is recorded, and the model has to read the file once more.
	 */
	private async statesAfter(call: Pick<CodingAgentToolCall, 'id' | 'name' | 'arguments'>): Promise<FileStates> {
		const before = this.statesBefore.get(call.id);
		if (before && isReadTool(call.name)) {
			return before;
		}
		const files = this.verification.trackedFiles(call.name, call.arguments);
		let now = await this.fileStates(files);
		if (!before) {
			return now;
		}
		for (let waited = 0; waited < EDIT_LANDING_WAIT_MS; waited += EDIT_LANDING_STEP_MS) {
			if (files.every(file => before.get(file) === undefined)) {
				break;
			}
			const last = now;
			await new Promise(resolve => setTimeout(resolve, EDIT_LANDING_STEP_MS));
			now = await this.fileStates(files);
			if (files.every(file => now.get(file) === last.get(file) && (before.get(file) === undefined || now.get(file) !== before.get(file)))) {
				break;
			}
		}
		return now;
	}

	/** Records retrievals parked since the last call, then this read or edit. Context relevance only; never blocks a tool. */
	private noteContextUsage(call: CodingAgentToolCall, input: unknown): void {
		if (!this.contextUsage) {
			return;
		}
		try {
			for (const retrieval of takePendingRetrievals(this.workspaceRoot)) {
				this.contextUsage.recordRetrieval(retrieval);
			}
			this.contextUsage.recordToolCall(call.name, input);
		} catch {
			// Measurement must not break a tool call.
		}
	}

	/** Writes the usage line for this turn once. `finalText` is the last assistant text, for the citation share. */
	private async flushContextUsage(finalText: string | undefined): Promise<void> {
		const tracker = this.contextUsage;
		if (!tracker || this.contextUsageFlushed) {
			return;
		}
		this.contextUsageFlushed = true;
		try {
			for (const retrieval of takePendingRetrievals(this.workspaceRoot)) {
				tracker.recordRetrieval(retrieval);
			}
			tracker.recordFinalText(finalText);
			if (tracker.retrievalCount === 0 || !this.workspaceRoot) {
				return;
			}
			await appendContextUsageSample(this.workspaceRoot, tracker.toRecord({ sessionId: this.sessionId }));
			// Backend report is opt-in (TEENVA_CONTEXT_USAGE_REPORT=1) and fire-and-forget.
			const reports = tracker.usageReports().filter(report => isBackendQueryId(report.query_id));
			if (reports.length > 0) {
				void reportContextUsageRemote(reports);
			}
		} catch {
			// Idle metrics must not break the turn.
		}
	}

	/** A terminal command run after the checkpoint can change things a file restore does not undo. Remember it. */
	private recordTerminalForCheckpoint(call: CodingAgentToolCall, parsed: { input: unknown; command?: string }): void {
		if (!this.checkpointId || !parsed.command || !/run_?in_?terminal/i.test(call.name)) {
			return;
		}
		const cwd = parsed.input && typeof parsed.input === 'object' && typeof (parsed.input as { cwd?: unknown }).cwd === 'string' ? (parsed.input as { cwd: string }).cwd : this.workspaceRoot;
		recordTerminalRun(this.checkpointId, { command: parsed.command, cwd });
	}

	/**
	 * Remembers the text of a script the model writes (file tools, heredoc or redirect in a terminal command),
	 * so the terminal guard can judge it when it is run. The terminal tool judges and records with the real cwd.
	 */
	private recordScriptWrite(call: CodingAgentToolCall): void {
		if (!scriptScanEnabled()) {
			return;
		}
		const base = codingAgentWorkspaceRoots(this.workspaceRoot)[0] ?? this.workspaceRoot ?? process.cwd();
		try {
			if (/run_?in_?terminal/i.test(call.name)) {
				const command = parseToolInput(call.arguments).command;
				if (command) {
					recordTerminalWrites(sessionScriptLedger, command, base);
				}
			} else {
				recordToolWrite(sessionScriptLedger, call.name, call.arguments, base);
			}
		} catch {
			// The ledger is best effort. A parse problem must not stop the tool.
		}
	}

	/** tool_result hook, plus any soft-loop warning stored for this call. */
	async toolResultNotes(call: Pick<CodingAgentToolCall, 'id' | 'name' | 'arguments'>): Promise<CodingAgentToolResultNotes> {
		const prefix = this.prefixes.get(call.id) ?? '';
		let hookNote = '';
		const parsed = parseToolInput(call.arguments);
		const after = await this.fireHook('tool_result', {
			tool: call.name,
			input: parsed.input,
			command: parsed.command,
			path: parsed.path,
		}, false);
		hookNote = after.note;
		const warning = this.warnings.get(call.id) ?? '';
		const suffixParts = [hookNote, warning].filter(part => part.length > 0);
		return {
			prefix: prefix ? `${prefix}\n` : '',
			suffix: suffixParts.length ? `\n${suffixParts.join('\n')}` : '',
		};
	}

	/** A new reply of the model. Calls held back in one reply count as one failure, because the model sent them before it saw the first block. */
	private roundReads: Array<{ name: string; input: unknown }> = [];
	private roundReadCount = 0;

	beginToolRound(calls: ReadonlyArray<{ readonly name: string; readonly arguments?: string }> = []): void {
		this.heldBackCounted = false;
		this.roundReads = [];
		this.roundReadCount = 0;
		if (calls.length > 0) {
			this.memory?.beginStep(calls);
		}
	}

	/** Stop after 4 identical reads in one reply, and skip reads past 12. */
	replyReadDecision(name: string, args: string): { blockMessage: string; stopTurn?: boolean } | undefined {
		if (!isReadOrSearchTool(name)) {
			return undefined;
		}
		let input: unknown = {};
		try {
			input = JSON.parse(args || '{}');
		} catch {
			input = args;
		}
		this.roundReads.push({ name, input });
		this.roundReadCount += 1;
		const identical = identicalReadSearch(this.roundReads);
		if (identical) {
			return { blockMessage: `Stopped: the same read or search was called ${identical.times} times in one reply (${identical.what}).`, stopTurn: true };
		}
		if (this.roundReadCount > READ_SEARCH_PER_REPLY) {
			return { blockMessage: READ_SEARCH_SKIPPED };
		}
		return undefined;
	}

	/**
	 * A success clears the streak. The sixth failure in a row stops the turn.
	 * The caller shows `stopMessage` to the user.
	 */
	noteToolSuccess(): void {
		this.consecutiveFailures = 0;
	}

	noteToolFailure(heldBack = false): string | undefined {
		if (heldBack && this.heldBackCounted) {
			return undefined;
		}
		this.heldBackCounted ||= heldBack;
		this.consecutiveFailures++;
		if (this.consecutiveFailures >= CONSECUTIVE_TOOL_FAILURES) {
			return `Stopped after ${CONSECUTIVE_TOOL_FAILURES} consecutive tool failures.`;
		}
		return undefined;
	}

	/** `agent_start`. A block stops the turn. A missing hook does not. */
	async beginTurn(): Promise<string | undefined> {
		if (this.agentStarted) {
			return undefined;
		}
		const start = await this.fireHook('agent_start', {}, false);
		if (!start.proceed) {
			return start.note || 'agent_start blocked the run';
		}
		this.agentStarted = true;
		beginLessonTurn();
		return undefined;
	}

	/** `prompt_submit`, once, before the first model call. */
	async submitPromptOnce(): Promise<string | undefined> {
		if (this.promptSubmitted) {
			return undefined;
		}
		this.promptSubmitted = true;
		const submitted = await this.fireHook('prompt_submit', {}, false);
		if (!submitted.proceed) {
			return submitted.note || 'prompt_submit blocked the run';
		}
		this.promptNote = submitted.note;
		return undefined;
	}

	takePromptNote(): string {
		const note = this.promptNote;
		this.promptNote = '';
		return note;
	}

	/** `agent_end`, `agent_abort`, or `agent_error`. Only after `agent_start` proceeded. */
	async endTurn(kind: 'end' | 'abort' | 'error'): Promise<void> {
		if (!this.agentStarted) {
			return;
		}
		this.agentStarted = false;
		this.lastTurnKind = kind;
		const event: HookEvent = kind === 'abort' ? 'agent_abort' : kind === 'error' ? 'agent_error' : 'agent_end';
		await this.fireHook(event, {}, false);
	}

	/** Pages a cached tool result. The id is the one printed in the preview. */
	readCachedOutput(args: string): string {
		const parsed = parseToolInput(args);
		const record = parsed.input && typeof parsed.input === 'object' && !Array.isArray(parsed.input)
			? parsed.input as Record<string, unknown>
			: {};
		const id = typeof record.id === 'string' ? record.id : '';
		if (!id) {
			return 'read_cached_output requires an id from a cached tool result';
		}
		const offset = typeof record.offset === 'number' ? record.offset : undefined;
		return this.cache.read(id, offset);
	}

	/**
	 * Redacts, caches a long result, appends matching glob rules, and fires
	 * `afterFileEdit` / `subagentStop`. The returned text is what the model sees.
	 */
	async settleToolResult(
		call: Pick<CodingAgentToolCall, 'id' | 'name' | 'arguments' | 'isEdit' | 'isSubagent'>,
		text: string,
		explicitFailure: boolean,
		cancelled: boolean,
	): Promise<CodingAgentSettledToolResult> {
		const whole = takeLargeToolResult(call.id);
		const redacted = redactCodingAgentToolText(whole !== undefined && text.includes('[Tool response was too long and was truncated.]') ? whole : text);
		let body = this.memory ? redacted : this.previewForTranscript(call.id, redacted);
		const glob = await this.globRuleSuffix(call.arguments);
		const failedEarly = !cancelled && codingAgentToolResultFailed(redacted, explicitFailure);
		const knowledge = cancelled ? '' : await this.knowledgeSuffix(call, redacted, failedEarly);
		const notes = await this.toolResultNotes({ id: call.id, name: call.name, arguments: call.arguments });
		let afterEdit = '';
		const failed = !cancelled && codingAgentToolResultFailed(redacted, explicitFailure);
		let knownFix = '';
		if (!cancelled) {
			const states = failed ? undefined : await this.statesAfter(call);
			this.verification.afterTool(call.name, call.arguments, redacted, failed, { callId: coreToolCallId(call.id), states });
			currentLessonGuard().afterTool({ name: call.name, input: call.arguments }, failed);
			if (this.memory) {
				const input = parseInput(call.arguments);
				const paths = this.verification.trackedFiles(call.name, call.arguments);
				const touched = paths.length > 0 ? paths : toolTouchedPaths(input);
				if (call.isEdit && !failed && this.workspaceRoot) {
					for (const file of touched) {
						const relative = relativePath(this.workspaceRoot, file);
						if (relative) {
							await refreshAgentMemoryFile(this.workspaceRoot, relative);
						}
					}
				}
				const shown = await this.withMemory(memory => memory.afterTool({ id: coreToolCallId(call.id), name: call.name, input, output: redacted, failed }, touched)) ?? redacted;
				body = this.previewForTranscript(call.id, shown);
				if (shown !== redacted) {
					this.fullToolText.set(coreToolCallId(call.id), redacted);
				}
			}
			// Backend boosts (plan save, "Known fix" hint on a repeated failure). Best effort, bounded, silent on failure.
			const hint = await observeBackendToolResult(this.sessionId, this.workspaceRoot, { name: call.name, arguments: call.arguments, text: redacted, failed });
			knownFix = hint ? `\n${hint}` : '';
		}
		if (cancelled && this.memory) {
			body = this.previewForTranscript(call.id, redacted);
		}
		this.statesBefore.delete(call.id);
		this.reasoningFlow.noteTool(isEditOrCheck(call.name, call.arguments), failed);
		if (call.isEdit && !failed && !cancelled) {
			const parsed = parseToolInput(call.arguments);
			const edited = await this.fireHook('afterFileEdit', {
				tool: call.name,
				path: parsed.path,
				input: parsed.input,
			}, false);
			afterEdit = edited.note;
		}
		const habit = cancelled ? '' : this.workHabitNote(call, redacted, failed);
		const logs = cancelled ? '' : await this.logFilesNote(call.arguments, redacted, failed);
		let subagentNote = '';
		if (call.isSubagent && this.subagentsStarted.has(coreToolCallId(call.id))) {
			this.subagentsStarted.delete(coreToolCallId(call.id));
			const parsed = parseToolInput(call.arguments);
			const stopped = await this.fireHook('subagentStop', {
				tool: call.name,
				path: parsed.path,
				input: parsed.input,
			}, false);
			subagentNote = stopped.note;
		}
		let stopMessage: string | undefined;
		if (!cancelled) {
			stopMessage = failed ? this.noteToolFailure() : undefined;
			if (!failed) {
				this.noteToolSuccess();
			}
		}
		const extra = [afterEdit, subagentNote, habit, logs].filter(part => part.length > 0).join('\n');
		const handed = call.isSubagent && !cancelled ? await this.takeSubagentHandoff(call.id) : '';
		await this.writeActivity(call.name, call.arguments, redacted, cancelled ? 'cancelled' : failed ? 'failed' : 'ok');
		return {
			text: `${notes.prefix}${body}${notes.suffix}${glob}${knowledge}${extra ? `\n${extra}` : ''}${knownFix}${handed ? `\n${handed}` : ''}`,
			stopMessage,
		};
	}

	/** Findings and the read log of the subagent that just finished. Reads are marked cleared on this agent. */
	private async takeSubagentHandoff(callId: string): Promise<string> {
		if (!this.workspaceRoot) {
			return '';
		}
		const child = agentMemoryFor(this.workspaceRoot, subagentMemoryKey(this.sessionId, coreToolCallId(callId)));
		const handoff = child ? subagentHandoff(child.task.snapshot()) : undefined;
		if (!handoff) {
			return '';
		}
		await this.withMemory(memory => {
			memory.adoptHandoff(handoff.findings, handoff.reads);
		});
		return subagentHandoffText(handoff);
	}

	/** The task-state fallback, or undefined when the memory recorded nothing. */
	async taskFallback(): Promise<string | undefined> {
		await this.memoryReady;
		const handoff = this.memory ? subagentHandoff(this.memory.task.snapshot()) : undefined;
		return handoff ? subagentTaskFallback(handoff, '') : undefined;
	}

	/** At most one short note for this result. Not in Ask and Plan, which make no changes and run no checks. */
	private workHabitNote(call: Pick<CodingAgentToolCall, 'name' | 'isEdit'>, text: string, failed: boolean): string {
		const mode = agentModeFromChatMode(this.modeName);
		if (mode === 'ask' || mode === 'plan' || !workHabitsEnabled()) {
			return '';
		}
		return this.verification.takeFirstFailure() ? FAILED_CHECK_NOTE : this.progress.note(call.name, text, call.isEdit && !failed) ?? '';
	}

	/**
	 * After the first tool call of a turn: the log files of the workspace when it is about a timeout, and names in the
	 * request that no file has. Also notes when a log file was opened.
	 */
	private async logFilesNote(args: string, text: string, failed: boolean): Promise<string> {
		if (!this.fixChecks || !this.fixChecksOn()) {
			return '';
		}
		let note = '';
		if (!this.logsNamed) {
			this.logsNamed = true;
			note = (this.fixChecks.wantsLogs && this.workspaceRoot ? this.fixChecks.startNote(await findLogFiles(this.workspaceRoot).catch(() => [])) : undefined) ?? '';
			const root = this.workspaceRoot;
			const missing = root ? await missingNamesNote(this.turnPrompt, query => new DiskHost(root).search({ query })) : undefined;
			note = [note, missing].filter(Boolean).join('\n');
		}
		if (!failed) {
			this.fixChecks.noteTool(args, text);
		}
		return note;
	}

	private fixChecksOn(): boolean {
		return agentModeFromChatMode(this.modeName) === 'agent' && workHabitsEnabled();
	}

	/** One JSON line for this model turn. Counts and ids only — no file or command text. */
	async appendTurnMetrics(record: {
		model: string;
		turn: number;
		toolNames: readonly string[];
		stopReason: string;
		retryClass: string;
		providerInputTokens?: number;
		/** Per-round wall time and token counts. See `turn-timing.ts`. */
		timing?: object;
	}): Promise<void> {
		if (!this.workspaceRoot || !this.sessionId) {
			return;
		}
		const toolCounts: Record<string, number> = {};
		for (const name of record.toolNames) {
			const key = name.slice(0, 64);
			if (!key) {
				continue;
			}
			toolCounts[key] = (toolCounts[key] ?? 0) + 1;
		}
		const line: Record<string, unknown> = {
			model: record.model.slice(0, 120),
			turn: record.turn,
			toolCounts,
			compactions: this.compactionCount,
			stopReason: record.stopReason,
			tokenEstimate: this.lastTokenEstimate,
			retryClass: record.retryClass,
		};
		if (this.memory && this.memoryStart) {
			const now = this.memory.metrics;
			const start = this.memoryStart;
			line.memory = {
				savedTokens: now.savedTokens - start.savedTokens,
				focusedReads: now.focusedReads - start.focusedReads,
				repeatedReads: now.repeatedReads - start.repeatedReads,
				clearedResults: now.clearedResults - start.clearedResults,
				compactions: now.memoryCompactions - start.memoryCompactions,
				ms: Math.round(now.memoryMs - start.memoryMs),
				bytes: this.memoryBytes,
			};
		}
		if (this.reviewMs !== undefined) {
			line.reviewMs = this.reviewMs;
			this.reviewMs = undefined;
		}
		if (this.stepReasoning) {
			line.reasoning = this.stepReasoning;
		}
		if (typeof record.providerInputTokens === 'number') {
			line.providerInputTokens = record.providerInputTokens;
		}
		// Did the last build, type check or get_errors pass as of this turn? The last line of a session is its final state.
		Object.assign(line, buildMetricsFields(this.verification.lastBuildStatus()));
		Object.assign(line, knowledgeCounters(this.workspaceRoot, this.sessionId));
		for (const [key, value] of Object.entries(record.timing ?? {}) as Array<[string, unknown]>) {
			if (typeof value === 'number') {
				line[key] = value;
			}
		}
		const file = sessionMetricsPath(this.workspaceRoot, this.sessionId);
		try {
			await mkdir(path.dirname(file), { recursive: true });
			await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8');
		} catch (err) {
			this.log(`[CodingAgent] metrics write failed: ${errorText(err)}`);
		}
		publishTurnMetrics({ workspaceRoot: this.workspaceRoot, sessionId: this.sessionId, line: line as MetricsLine });
	}

	/**
	 * Text to send as the next user message when the model is about to stop after changing code
	 * without a passing check, or after a fix whose tests did not run. At most two per turn. `toolNames` are the tools
	 * the model could call, `prompt` is the user's request.
	 */
	async verificationNudge(toolNames: readonly string[], prompt = '', assistantTexts: readonly string[] = []): Promise<string | undefined> {
		const canCheck = toolNames.some(name => CHECK_TOOL_NAMES.has(canonicalToolName(name)));
		await this.nameProjectChecks(toolNames.some(name => canonicalToolName(name) === 'get_errors'), prompt);
		for (const text of assistantTexts) {
			currentLessonGuard().noteAssistant(text);
		}
		if (currentLessonGuard().mayStopVerifyNudge) {
			return undefined;
		}
		const nudge = this.verification.stopNudge(canCheck);
		this.nudged ||= nudge !== undefined;
		return nudge;
	}

	/** Puts the project's own command into the verify nudge. Any failure keeps the general wording. */
	private async nameProjectChecks(hasErrorTool: boolean, prompt: string): Promise<void> {
		const root = this.workspaceRoot;
		const changed = this.verification.changedFiles;
		if (!root || changed.length === 0) {
			return;
		}
		try {
			const files = changed.map(file => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')).filter(file => !file.startsWith('..'));
			if (files.length === 0) {
				return;
			}
			const checks = await findProjectChecks(files, {
				exists: file => stat(path.join(root, file)).then(info => info.isFile(), () => false),
				read: file => readFile(path.join(root, file), 'utf8').catch(() => undefined),
				filesIn: folder => readdir(path.join(root, folder), { recursive: true }).then(names => names.map(name => `${folder}/${name.split(path.sep).join('/')}`), () => []),
			});
			this.verification.requiredTests = agentModeFromChatMode(this.modeName) === 'agent' && asksForFix(prompt) ? testCommandText(checks) : undefined;
			this.verification.projectHasChecks = checks.hasManifest;
			this.verification.checkHint = projectCheckHint(checks, hasErrorTool) ?? this.verification.checkHint;
		} catch (err) {
			this.log(`[CodingAgent] project check lookup failed: ${errorText(err)}`);
		}
	}

	/**
	 * The finish checks for a turn that has no `task_complete` tool. Text to send as the next user message when the
	 * model stops after changing files, or undefined. At most two per turn, and a check that fails to run never blocks.
	 */
	async finishNudge(facts: AgentStopFacts): Promise<string | undefined> {
		if (this.stopCheckNudges >= MAX_STOP_CHECK_NUDGES || !agentStopChecksEnabled()) {
			return undefined;
		}
		try {
			for (const text of facts.assistantTexts) {
				currentLessonGuard().noteAssistant(text);
			}
			const status = this.verification.status;
			currentLessonGuard().noteCheck(status.checkRan && !status.lastCheckFailed && !status.uncheckedEdits);
			currentLessonGuard().setRequest(facts.prompt ?? '');
			if (this.workspaceRoot) {
				currentLessonGuard().setTree(await readUserTree(this.workspaceRoot));
			}
			const lessonFinish = await currentLessonGuard().finish(
				facts.askReviewer
					? async prompt => (await facts.askReviewer!('You judge whether coding lessons were followed. Reply with JSON only.', prompt, { definitions: [], run: async () => '' })) ?? ''
					: undefined,
				this.verification.changedFiles.join('\n'),
				facts.prompt ?? '',
			);
			if (lessonFinish.refusal) {
				this.nudged = true;
				return lessonFinish.refusal;
			}
			if (lessonFinish.verdicts.length > 0) {
				const { reportLessonFollow } = await import('../../../../../teenva-agent/src/lesson-guard.ts');
				const { resolveRemote } = await import('./codeIndexSync');
				await reportLessonFollow(await resolveRemote(), lessonFinish.verdicts);
			}
			if (lessonFinish.stopTurn || currentLessonGuard().shouldEndTurn) {
				return undefined;
			}
			const mode = agentModeFromChatMode(this.modeName);
			const changed = this.verification.changedFiles.map(file => path.resolve(this.workspaceRoot ?? '', file));
			if (mode === 'ask' || mode === 'plan' || changed.length === 0) {
				return undefined;
			}
			const present = await Promise.all(changed.map(file => stat(file).then(() => true, () => false)));
			const files = changed.filter((_file, index) => present[index]);
			const errors = this.errorBaseline.newErrors(files);
			const errorKey = errors.map(error => `${error.path}:${error.message}`).join('\n');
			const repeated = errorKey === this.lastReportedErrors;
			// Asked at most once each, so they do not count towards the limit above. New errors come first.
			const fix = (repeated || errors.length === 0) && this.fixChecksOn() ? this.fixChecks?.finishNudge(files, this.verification.renames.all, this.verification.testsPassed) : undefined;
			if (fix) {
				this.nudged = true;
				return fix;
			}
			const root = this.workspaceRoot;
			const docs = root && errors.length === 0 ? await this.docCheck.finishNudge(this.verification.renames.all, files.map(file => path.relative(root, file).split(path.sep).join('/')), {
				topFiles: () => readdir(root),
				read: file => readFile(path.join(root, file), 'utf8'),
			}) : undefined;
			if (docs) {
				this.nudged = true;
				return docs;
			}
			const { agentStopNudge } = await import('./codingAgentFinishGate');
			const nudge = await agentStopNudge({
				requestSeen: true,
				modeName: this.modeName,
				prompt: facts.prompt,
				requestId: facts.requestId,
				sessionId: this.sessionId,
				workspaceRoot: this.workspaceRoot,
				touchedFiles: files.map(file => ({ uri: vscode.Uri.file(file).toString(), path: file })),
				// The model has seen these errors already and stopped anyway, so asking again would not help.
				diagnostics: repeated ? [] : errors,
				changedLines: this.verification.changedLines,
				summary: facts.assistantTexts.at(-1),
				assistantTexts: [...facts.assistantTexts],
				todos: todosFromCalls(facts.toolCalls),
				textBefore: file => this.turnDiff.textBefore(file),
			}, undefined, paths => this.independentReview(paths, facts));
			if (nudge) {
				this.stopCheckNudges++;
				this.nudged = true;
				this.lastReportedErrors = errorKey;
			}
			return nudge;
		} catch (err) {
			this.log(`[CodingAgent] stop checks failed: ${errorText(err)}`);
			return undefined;
		}
	}

	/** Once per turn, for a change of more than 3 code files. Undefined when it did not run or gave no usable answer. */
	private async independentReview(files: readonly string[], facts: AgentStopFacts): Promise<{ nudge?: string } | undefined> {
		if (this.independentReviewRan || !facts.askReviewer || files.filter(file => !isTestPath(path.relative(this.workspaceRoot ?? '', file))).length <= REVIEW_ABOVE_FILES || !independentReviewEnabled()) {
			return undefined;
		}
		this.independentReviewRan = true;
		const started = Date.now();
		try {
			const root = this.workspaceRoot ?? '';
			const diff = await this.turnDiff.unified(files, root);
			if (!diff) {
				return undefined;
			}
			const { reviewFileTool } = await import('./codingAgentReviewFiles');
			const runTool = reviewFileTool(root, facts.isIgnored, async file => {
				const read = await this.fireHook('beforeReadFile', { tool: 'read_file', path: file }, false);
				return read.proceed ? undefined : read.note || 'beforeReadFile blocked the read';
			});
			let looked = 0;
			const tools: ReviewTools = { definitions: FRESH_REVIEW_TOOLS, run: (name, args) => { looked++; return runTool(name, args); } };
			const findings = freshReviewFindings(await facts.askReviewer(FRESH_REVIEW_SYSTEM, freshReviewPrompt({ request: facts.prompt, files: files.map(file => path.relative(root, file)), diff }), tools));
			this.log(`[CodingAgent] independent review: ${findings === undefined ? 'no usable answer' : `${findings.length} findings`}, ${looked} file reads and searches`);
			return findings && (findings.length > 0 ? { nudge: freshReviewNudge(files.length, findings) } : {});
		} catch (err) {
			this.log(`[CodingAgent] independent review failed: ${errorText(err)}`);
			return undefined;
		} finally {
			this.reviewMs = Date.now() - started;
		}
	}

	/** Whether the model should think before the request that is about to be sent. Undefined leaves it to the server. */
	nextStepReasoning(modelId: string, prompt: string): StepReasoning {
		const mode = agentModeFromChatMode(this.modeName);
		const choice = this.reasoningFlow.next({ prompt, modeName: mode, nudged: this.nudged, tracker: this.verification });
		this.nudged = false;
		// Ask, Plan and Debug have their own profile on the server.
		this.stepReasoning = mode === 'agent' && teenvaReasoningFlow(modelId) ? choice : undefined;
		return this.stepReasoning;
	}

	overflowRetried(): boolean {
		return this.didOverflowRetry;
	}

	markOverflowRetried(): void {
		this.didOverflowRetry = true;
	}

	/** Compact before the model request when the estimate crosses the coding-agent budget. */
	async compactIfNeeded(messages: Raw.ChatMessage[], endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken): Promise<Raw.ChatMessage[] | undefined> {
		try {
			if (this.stable) {
				messages = this.stable.hold(messages);
			}
			this.rendered = messages;
			let kept = this.withCompactedHistory(messages);
			if (this.cleared.size > 0 || this.clearedReasoning.size > 0) {
				kept = this.withCleared(kept ?? messages);
			}
			let converted = convertPrompt(kept ?? messages);
			// Also covers history that was shortened elsewhere, for example by the chat's own summary: those results are missing here.
			this.verification.noteHistory(toolResultIds(converted.agents));
			await this.observeMemory(converted);
			const manual = compactCommandFrom(converted.agents);
			const replays = teenvaReplaysReasoning(endpoint.model);
			let estimated = this.promptTokens(kept ?? messages, converted, replays);
			if (!manual && this.memory && estimated > compactionBudget(INPUT_WINDOW) * CLEAR_AT) {
				const cleared = await this.clearOld(kept ?? messages, converted, estimated, replays);
				if (cleared) {
					kept = cleared.messages;
					converted = convertPrompt(kept);
					estimated = cleared.tokens;
				}
			}
			this.lastTokenEstimate = estimated;
			const should = codingAgentShouldCompact(estimated) || manual !== undefined;
			this.log(`[CodingAgent] tokens=${estimated} budget=${compactionBudget(0)} shouldCompact=${should} manual=${manual !== undefined}`);
			const result = should ? await this.compact(converted, endpoint, location, token, manual) ?? kept : kept;
			this.noteTurnSteps(result ?? messages);
			const sent = await this.withTaskState(result, messages);
			return sent ?? (this.stable?.active ? messages : undefined);
		} catch (err) {
			this.log(`[CodingAgent] compaction failed: ${errorText(err)}`);
			return this.stable?.active ? messages : undefined;
		}
	}

	private async observeMemory(converted: ConvertedPrompt): Promise<void> {
		await this.withMemory(async memory => {
			const full = this.compacted ? convertPrompt(this.rendered) : converted;
			if (!this.memoryObserved) {
				this.memoryObserved = true;
				const start = this.requestIndex(full.agents);
				memory.skip(start >= 0 ? full.agents.slice(0, start) : full.agents);
				if (memory.task.corrections.length === 0) {
					const raw = start >= 0 ? full.rawByAgent.get(full.agents[start]) : undefined;
					memory.task.adoptRequirements(`${raw ? messageTurnContext(raw) : ''}\n${full.systemText}\n${start >= 0 ? full.agents[start].content : ''}`);
				}
			}
			const late = this.stable?.context.lateText ?? '';
			if (late.length > this.lateAdopted) {
				if (memory.task.corrections.length === 0) {
					memory.task.adoptRequirements(late.slice(this.lateAdopted));
				}
				this.lateAdopted = late.length;
			}
			memory.observe(full.agents, message => {
				const raw = full.rawByAgent.get(message);
				return raw ? replayedReasoning([raw]) : '';
			});
			memory.task.reads.setVisible(toolResultIds(converted.agents).filter(id => !this.cleared.has(id)));
			if (this.workspaceRoot) {
				this.memoryBytes = enforceAgentMemory(this.workspaceRoot);
			}
		});
	}

	/** Where this turn's request stands in the messages. */
	private requestIndex(messages: readonly Message[]): number {
		if (!this.turnPrompt.trim()) {
			return -1;
		}
		let loose = -1;
		const probe = this.turnPrompt.trim().slice(0, 200);
		for (let index = messages.length - 1; index >= 0; index--) {
			const message = messages[index];
			if (message.role !== 'user' || isSessionSummary(message) || isLoopNote(message.content)) {
				continue;
			}
			if (message.content.includes(probe)) {
				return index;
			}
			if (loose < 0 && holdsRequest([message], this.turnPrompt)) {
				loose = index;
			}
		}
		return loose;
	}

	/** Stage 1: old tool results become short references. Done in batches, so the prompt cache mostly holds. */
	private async clearOld(messages: Raw.ChatMessage[], converted: ConvertedPrompt, estimated: number, replays: boolean): Promise<{ messages: Raw.ChatMessage[]; tokens: number } | undefined> {
		const memory = this.memory;
		if (!memory || memory.task.step - this.clearedAtStep < 4) {
			return undefined;
		}
		const least = minClearTokens(compactionBudget(INPUT_WINDOW));
		const plan = await this.withMemory(session => session.clearing(converted.agents, new Set(this.cleared.keys()), least));
		if (!plan || plan.results.size === 0) {
			if (plan?.savedTokens) {
				// Look again a few steps later.
				this.clearedAtStep = memory.task.step;
				this.log(`[CodingAgent] skipped clearing: about ${plan.savedTokens} tokens is below ${least}`);
			}
			return undefined;
		}
		this.stable?.expectMiss('clearing');
		this.clearedAtStep = memory.task.step;
		for (const [id, text] of plan.results) {
			this.cleared.set(id, text);
		}
		if (replays) {
			for (const id of plan.reasoning) {
				this.clearedReasoning.add(id);
			}
		}
		const next = this.withCleared(messages);
		const tokens = Math.max(0, estimated - plan.savedTokens);
		const calls = callIds(next);
		this.promptUsage = calls.size > 0 ? { tokens, calls } : undefined;
		this.verification.noteHistory(toolResultIds(converted.agents).filter(id => !this.cleared.has(id)), toolResultIds(converted.agents));
		this.log(`[CodingAgent] cleared ${plan.results.size} old tool results, about ${plan.savedTokens} tokens`);
		return { messages: next, tokens };
	}

	private withCleared(messages: readonly Raw.ChatMessage[]): Raw.ChatMessage[] {
		return messages.map(message => {
			if (message.role === Raw.ChatRole.Tool && message.toolCallId) {
				const text = this.cleared.get(coreToolCallId(message.toolCallId));
				return text === undefined ? message : { ...message, content: [toTextPart(text)] };
			}
			if (message.role === Raw.ChatRole.Assistant && message.toolCalls?.length && this.clearedReasoning.has(coreToolCallId(message.toolCalls[0].id))) {
				const content = message.content.filter(part => part.type !== Raw.ChatCompletionContentPartKind.Opaque || !rawPartAsThinkingData(part));
				return content.length === message.content.length ? message : { ...message, content };
			}
			return message;
		});
	}

	/** The task state goes after the latest tool result. */
	private async withTaskState(result: Raw.ChatMessage[] | undefined, original: Raw.ChatMessage[]): Promise<Raw.ChatMessage[] | undefined> {
		const memory = this.memory;
		if (!memory) {
			return result;
		}
		const messages = result ?? original;
		let index = messages.length - 1;
		while (index >= 0 && messages[index].role === Raw.ChatRole.User) {
			index--;
		}
		const last = messages[index];
		if (!last || last.role !== Raw.ChatRole.Tool || !Array.isArray(last.content)) {
			return result;
		}
		const tail = await this.withMemory(async session => {
			await session.followStep(compactionBudget(INPUT_WINDOW));
			return session.tail();
		});
		if (!tail) {
			return result;
		}
		const copy = messages.slice();
		copy[index] = { ...last, content: [...last.content, toTextPart(`\n\n${tail}`)] };
		return copy;
	}

	/** Lets the repeat guard see the whole turn, also after a compaction. */
	private noteTurnSteps(sent: readonly Raw.ChatMessage[]): void {
		if (!repeatGuardEnabled() || (!this.compacted && this.cleared.size === 0)) {
			return;
		}
		const lastCall = [...sent].reverse().find(message => message.role === Raw.ChatRole.Assistant && message.toolCalls?.length);
		const id = lastCall?.role === Raw.ChatRole.Assistant ? lastCall.toolCalls?.[0]?.id : undefined;
		if (!id) {
			return;
		}
		const full = convertPrompt(this.rendered);
		const start = this.requestIndex(full.agents);
		if (start < 0) {
			return;
		}
		const turn = full.agents.slice(start + 1);
		const results = new Map(turn.flatMap(message => message.role === 'tool' && message.toolCallId ? [[message.toolCallId, this.fullToolText.get(message.toolCallId) ?? message.content] as const] : []));
		const steps: TurnStep[] = turn.filter(message => message.role === 'assistant').slice(-16).map(message => {
			const raw = full.rawByAgent.get(message);
			return {
				text: message.content,
				thinking: raw ? replayedReasoning([raw]) : '',
				calls: (message.toolCalls ?? []).map(call => ({ name: call.name, input: call.input, result: results.get(call.id) ?? '' })),
			};
		});
		rememberTurnSteps(id, steps);
	}

	/** The provider's token count for a prompt that was just sent. */
	notePromptTokens(sent: readonly Raw.ChatMessage[], tokens: number | undefined): void {
		const calls = callIds(sent);
		this.promptUsage = tokens && tokens > 0 && calls.size > 0 ? { tokens, calls } : undefined;
		if (tokens && tokens > 0) {
			const converted = convertPrompt(sent);
			const chars = promptChars(converted, '');
			if (chars > 0) {
				this.charsPerToken = chars / tokens;
			}
		}
	}

	/** The character estimate runs about twice the real count. After the first request only what is new since then is estimated. A compaction keeps the measured ratio. */
	private promptTokens(messages: readonly Raw.ChatMessage[], converted: ConvertedPrompt, replaysReasoning: boolean): number {
		const reasoning = (part: readonly Raw.ChatMessage[]) => replaysReasoning ? replayedReasoning(part) : '';
		const seen = this.promptUsage ? lastCallIndex(messages, this.promptUsage.calls) : -1;
		if (this.promptUsage && seen >= 0) {
			const fresh = messages.slice(seen + 1);
			const added = convertPrompt(fresh);
			return this.promptUsage.tokens + this.estimateFromChars(promptChars(added, reasoning(fresh)), added.agents, added.contextText + reasoning(fresh));
		}
		return this.estimateFromChars(promptChars(converted, reasoning(messages)), converted.agents, converted.systemText + converted.contextText + reasoning(messages));
	}

	private estimateFromChars(chars: number, agents: Message[], extra: string): number {
		if (this.charsPerToken && this.charsPerToken > 0) {
			return Math.ceil(chars / this.charsPerToken);
		}
		return estimateTokens(agents, extra);
	}

	/** Puts the earlier compaction in place of the messages it covered. Undefined when there is none, or the history no longer matches. */
	private withCompactedHistory(messages: Raw.ChatMessage[]): Raw.ChatMessage[] | undefined {
		const saved = this.compacted;
		if (!saved) {
			return undefined;
		}
		const last = lastCallIndex(messages, saved.calls);
		if (last < 0) {
			this.compacted = undefined;
			return undefined;
		}
		const rest = messages.slice(last + 1).filter(message => message.role !== Raw.ChatRole.System);
		// User messages before the next reply were part of the compacted prompt already.
		const reply = rest.findIndex(message => message.role === Raw.ChatRole.Assistant);
		const fresh = reply >= 0
			? [...rest.slice(0, reply).filter(message => isLoopNote(messageText(message)) && !saved.trailing.has(messageText(message))), ...rest.slice(reply)]
			: rest.filter(message => !saved.trailing.has(messageText(message)));
		return [
			...messages.filter(message => message.role === Raw.ChatRole.System),
			...(saved.now ? [systemMessage(saved.now)] : []),
			...saved.messages,
			...fresh,
		];
	}

	/** One overflow compaction. The caller retries the request once with the result. */
	async compactAfterOverflow(messages: Raw.ChatMessage[], endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken): Promise<Raw.ChatMessage[] | undefined> {
		try {
			const compacted = await this.compact(convertPrompt(withoutTaskState(messages)), endpoint, location, token, undefined, true);
			return compacted ? this.withTaskState(compacted, compacted) : undefined;
		} catch (err) {
			this.log(`[CodingAgent] overflow compaction failed: ${errorText(err)}`);
			return undefined;
		}
	}

	async archivePrompt(messages: Raw.ChatMessage[], finalText?: string): Promise<void> {
		await this.flushContextUsage(finalText);
		const converted = convertPrompt(messages);
		const archived = [...converted.agents];
		if (finalText && archived.at(-1)?.content !== finalText) {
			archived.push({ role: 'assistant', content: finalText });
		}
		await this.withMemory(async memory => {
			memory.observe(archived, message => {
				const raw = converted.rawByAgent.get(message);
				return raw ? replayedReasoning([raw]) : '';
			});
			const written = [...new Set(memory.task.edits.map(edit => edit.path))];
			const hashes = await this.resultHashes(written.concat(memory.task.findings.map(item => item.path).filter((item): item is string => !!item)));
			memory.task.recordTurnEnd(finalText ?? archived.at(-1)?.content ?? '', written, hashes);
			memory.task.markLeftoverTodos(this.lastTurnKind);
			memory.forgetWorkingCode();
			await saveAgentMemory(memory, this.memorySessionId);
		});
		if (this.workspaceRoot && this.memorySessionId === this.sessionId && this.lastTurnKind === 'end') {
			await markPlanLeftover(this.workspaceRoot).catch(() => undefined);
		}
		if (archived.length === 0) {
			return;
		}
		await this.remember(archived);
	}

	private async writeActivity(tool: string, args: string, text: string, outcome: string): Promise<void> {
		if (!this.workspaceRoot) {
			return;
		}
		try {
			if (!this.activityCleaned) {
				this.activityCleaned = true;
				await cleanupActivityLogs(this.workspaceRoot);
			}
			await appendActivity(this.workspaceRoot, this.sessionId, {
				at: new Date().toISOString(),
				agent: this.agentLabel,
				tool,
				target: activityTarget(args),
				size: text.length,
				outcome,
				note: text.trim().split('\n')[0] ?? '',
			});
		} catch {
			// The activity log is a convenience.
		}
	}

	private async resultHashes(paths: readonly string[]): Promise<Array<{ path: string; hash: string }>> {
		if (!this.workspaceRoot) {
			return [];
		}
		const files = new Map<string, string>();
		for (const file of [...new Set(paths)].slice(0, 20)) {
			try {
				files.set(file, await readFile(path.join(this.workspaceRoot, file), 'utf8'));
			} catch {
				// A missing file has no hash.
			}
		}
		return hashesFromFiles(files);
	}

	release(): void {
		this.turnOutputs?.drop();
		this.turnOutputs = undefined;
		this.archive = [];
		if (this.memory) {
			idleAgentMemory(this.memory);
		}
		if (!this.claimedRoot) {
			return;
		}
		releaseSession(this.claimedRoot, this.sessionId);
		this.claimedRoot = undefined;
	}

	private claimForEdit(): string | undefined {
		if (!this.workspaceRoot) {
			return undefined;
		}
		if (this.claimedRoot) {
			return undefined;
		}
		const refusal = claimSession(this.workspaceRoot, this.sessionId);
		if (refusal) {
			return refusal;
		}
		this.claimedRoot = this.workspaceRoot;
		return undefined;
	}

	private async loadHook(): Promise<HookHandler | undefined> {
		if (this.hookReady) {
			return this.hook;
		}
		this.hookReady = true;
		if (!this.workspaceRoot) {
			return undefined;
		}
		try {
			this.hook = await createWorkspaceHook(this.workspaceRoot);
		} catch (err) {
			// A missing hook file must not stop the turn. A handler that throws on
			// tool_call still fails closed inside consultHook.
			const missing = isMissingFile(err);
			if (!missing) {
				this.hookFailed = true;
			}
			this.log(`[CodingAgent] hook load ${missing ? 'missing, failed open' : 'failed'}: ${errorText(err)}`);
			this.hook = undefined;
		}
		return this.hook;
	}

	/**
	 * `tool_call` fails closed. Every other event fails open, including a missing hook file.
	 */
	private async fireHook(
		event: HookEvent,
		fields: { tool?: string; path?: string; command?: string; input?: unknown },
		failClosed: boolean,
	): Promise<{ proceed: boolean; note: string }> {
		if (this.hookFailed) {
			return failClosed
				? { proceed: false, note: 'required tool_call hook failed' }
				: { proceed: true, note: '' };
		}
		try {
			return await consultHook(await this.loadHook(), { event, ...fields }, failClosed);
		} catch {
			return failClosed
				? { proceed: false, note: `required ${event} hook failed` }
				: { proceed: true, note: '' };
		}
	}

	private rememberPrefix(id: string, note: string): void {
		if (!note) {
			return;
		}
		const existing = this.prefixes.get(id);
		this.prefixes.set(id, existing ? `${existing}\n${note}` : note);
	}

	/** Stores the full redacted output and returns the 8 KB preview when the result is longer. */
	private previewForTranscript(id: string, text: string): string {
		const preview = this.cache.preview(id, text);
		if (preview !== text) {
			this.fullToolText.set(coreToolCallId(id), text);
		}
		return preview;
	}

	/**
	 * Teenva Knowledge: the rules for the file this call read or edited (once per session) and, after an edit, one line per
	 * rule the edit broke. Empty when the injection is off, the call touched no file or nothing applies.
	 */
	private async knowledgeSuffix(call: Pick<CodingAgentToolCall, 'name' | 'arguments'>, output: string, failed: boolean): Promise<string> {
		if (!this.workspaceRoot) {
			return '';
		}
		const parsed = parseToolInput(call.arguments);
		const paths = toolTouchedPaths(parsed.input);
		if (parsed.path && !paths.includes(parsed.path)) {
			paths.push(parsed.path);
		}
		return knowledgeAfterTool(this.workspaceRoot, this.sessionId, { toolName: call.name, paths, failed, output: output.slice(0, 20_000) });
	}

	/** Glob rules whose patterns match a path this call named. Always-on rules stay in the prompt. */
	private async globRuleSuffix(args: string): Promise<string> {
		if (!this.workspaceRoot) {
			return '';
		}
		const parsed = parseToolInput(args);
		const paths = toolTouchedPaths(parsed.input);
		if (parsed.path && !paths.includes(parsed.path)) {
			paths.push(parsed.path);
		}
		if (paths.length === 0) {
			return '';
		}
		const rules = await this.loadGlobRules();
		return matchingGlobRules(paths, rules, this.workspaceRoot);
	}

	private async loadGlobRules(): Promise<GlobRule[]> {
		if (this.globRulesLoaded) {
			return this.globRules ?? [];
		}
		this.globRulesLoaded = true;
		if (!this.workspaceRoot) {
			this.globRules = [];
			return [];
		}
		try {
			const context = await loadTeenvaWorkspaceContext(this.workspaceRoot);
			this.globRules = context.globRules;
		} catch (err) {
			this.log(`[CodingAgent] glob rules failed open: ${errorText(err)}`);
			this.globRules = [];
		}
		return this.globRules;
	}

	/** Snapshots the named files once, before the first mutating tool. Does not touch git. */
	private async checkpointBeforeFirstEdit(parsed: { input: unknown; path?: string }): Promise<void> {
		if (this.checkpointId || !this.workspaceRoot) {
			return;
		}
		const begun = beginCheckpoint(this.workspaceRoot, this.sessionId);
		this.checkpointId = begun.id;
		const paths = toolTouchedPaths(parsed.input);
		if (parsed.path && !paths.includes(parsed.path)) {
			paths.push(parsed.path);
		}
		const seen = new Set<string>();
		for (const filePath of paths) {
			const absolute = absoluteInsideWorkspace(this.workspaceRoot, filePath);
			if (!absolute || seen.has(absolute)) {
				continue;
			}
			seen.add(absolute);
			try {
				begun.files.set(absolute, await readFile(absolute, 'utf8'));
			} catch (err) {
				const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: string }).code : undefined;
				if (code === 'ENOENT') {
					begun.files.set(absolute, null);
				}
			}
		}
		await persistCheckpoint(begun.id);
	}

	/** Session jsonl keeps the full tool text. The summary is built from the preview messages. */
	private archiveMessage(message: Message): Message {
		const cloned = cloneMessage(message);
		const full = cloned.toolCallId ? this.fullToolText.get(cloned.toolCallId) : undefined;
		if (!full || cloned.role !== 'tool') {
			return cloned;
		}
		return { ...cloned, content: full };
	}

	private async compact(converted: ConvertedPrompt, endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken, manual?: { focus: string; fold: boolean }, overflow = false): Promise<Raw.ChatMessage[] | undefined> {
		if (token.isCancellationRequested || converted.agents.length === 0) {
			return undefined;
		}
		// Notes of the loop are no requests. Only one that waits for an answer survives the compaction.
		const { rest: agents, pending } = withoutLoopNotes(manual ? dropTrailingCompactCommand(converted.agents) : converted.agents);
		// Only a prompt that did not fit gets a shorter tail. A long turn may compact several times.
		const attempt = overflow ? this.tailAttempt : 0;
		const full = convertPrompt(this.rendered);
		let tailTokens = manual?.fold ? 0 : codingAgentTailTokens(attempt);
		let { head, tail } = partitionTranscript(agents, tailTokens);
		if (head.length === 0 && manual) {
			const folded = partitionTranscript(agents, 0);
			if (folded.head.length > 0) {
				head = folded.head;
				tail = folded.tail;
				tailTokens = 0;
			}
		}
		const rebuild = !manual && this.memory && this.memory.task.usable ? partitionForRebuild(agents, overflow ? codingAgentTailTokens(attempt + 1) : undefined) : undefined;
		const usual = { head, tail };
		if (rebuild && rebuild.head.length > 0) {
			head = rebuild.head;
			tail = rebuild.tail;
		}
		if (head.length === 0) {
			this.log(`[CodingAgent] compaction attempt ${attempt} kept the whole transcript (tail ${tailTokens})`);
			return undefined;
		}
		await this.fireHook('pre_compact', {}, false);
		await this.remember(full.agents);
		const request = this.requestMessage(full);
		const fromMemory = rebuild && rebuild.head === head ? await this.withMemory(memory => {
			memory.task.reads.setVisible(toolResultIds(tail).filter(id => !this.cleared.has(id)));
			return memory.summary(compactionBudget(INPUT_WINDOW), false);
		}) : undefined;
		if (!fromMemory) {
			this.memory?.forgetWorkingCode();
			if (usual.head.length > 0) {
				head = usual.head;
				tail = usual.tail;
			}
		}
		const summarySource = attempt === 0 ? codingAgentMessagesToSummarize(agents) : summaryHead(head, tail);
		const summaryText = fromMemory ?? await this.summarize(summarySource, endpoint, location, token, manual?.focus);
		if (token.isCancellationRequested) {
			return undefined;
		}
		const summary = sessionSummaryMessage(summaryText, this.workspaceRoot ? sessionLogRelative(this.workspaceRoot, this.sessionId) : 'the session history file');
		const tailRaw: Raw.ChatMessage[] = [];
		for (const message of [...tail, ...pending]) {
			const raw = converted.rawByAgent.get(message);
			if (raw) {
				tailRaw.push(raw);
			} else if (message.role === 'user') {
				tailRaw.push(userMessage(message.content));
			}
		}
		this.tailAttempt++;
		this.compactionCount++;
		this.verification.noteHistory(toolResultIds(tail), toolResultIds(converted.agents));
		this.log(`[CodingAgent] compacted attempt ${attempt} head=${head.length} tail=${tailRaw.length} tailTokens=${tailTokens}`);
		const now = fromMemory ? undefined : await this.workspaceNow(full.agents);
		const earlier = this.compacted?.now;
		const system = earlier ? converted.system.filter(message => messageText(message) !== earlier) : converted.system;
		// The request always stays in the prompt, word for word.
		const missing = request !== undefined && !holdsRequest(tail.filter(message => !isLoopNote(message.content)), this.turnPrompt);
		const earlierTask = fromMemory && this.memory && this.memory.task.request !== this.turnPrompt.trim() ? `Task: ${this.memory.task.request}\n\n` : '';
		const summaryBody = earlierTask ? summary.content.replace('\n\n', `\n\n${earlierTask}`) : summary.content;
		const summaryRaw = userMessage(now ? `${summaryBody}\n\n${now}` : summaryBody);
		let history = fromMemory && missing
			? [request, summaryRaw, ...tailRaw]
			: [summaryRaw, ...(missing ? [request] : []), ...tailRaw];
		if (this.stable) {
			const kept = missing ? request : request !== undefined ? converted.rawByAgent.get(tail[this.requestIndex(tail)]) : undefined;
			history = this.stable.afterCompaction(history, kept);
		}
		const calls = callIds(this.rendered);
		const trailing = this.rendered.slice(lastCallIndex(this.rendered, calls) + 1);
		this.compacted = calls.size > 0 ? { calls, trailing: new Set(trailing.map(messageText)), now: undefined, messages: history } : undefined;
		this.promptUsage = undefined;
		return [...system, ...history];
	}

	private async summarize(messages: Message[], endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken, focus?: string): Promise<string> {
		try {
			const response = await endpoint.makeChatRequest2({
				debugName: 'summarize',
				messages: [
					{ role: Raw.ChatRole.System, content: [toTextPart(codingAgentSummarySystem(focus))] },
					{ role: Raw.ChatRole.User, content: [toTextPart(codingAgentSummaryPrompt(summaryTranscript(messages)))] },
				],
				finishedCb: undefined,
				location,
				ignoreStatefulMarker: true,
				userInitiatedRequest: false,
				interactionTypeOverride: 'conversation-compaction',
				requestOptions: {
					tools: [],
					tool_choice: 'none',
					max_tokens: CODING_AGENT_SUMMARY_MAX_TOKENS,
					max_completion_tokens: CODING_AGENT_SUMMARY_MAX_TOKENS,
				},
				modelCapabilities: { enableThinking: false },
				...(this.stable ? { customMetadata: helperTurnMetadata() } : {}),
			}, token);
			if (response.type === ChatFetchResponseType.Success && response.value.trim()) {
				return response.value.trim();
			}
			if (response.type === ChatFetchResponseType.Length && response.truncatedValue.trim()) {
				this.log('[CodingAgent] summary was cut off at the limit; the cut-off text is kept');
				return response.truncatedValue.trim();
			}
			this.log(`[CodingAgent] summary request returned ${response.type}`);
		} catch (err) {
			this.log(`[CodingAgent] summary request failed: ${errorText(err)}`);
		}
		return fallbackSummary(messages);
	}

	/** This turn's request as the loop rendered it, or its text when the render lost it. */
	private requestMessage(full: ConvertedPrompt): Raw.ChatMessage | undefined {
		const prompt = this.turnPrompt.trim();
		if (!prompt || parseCompactCommand(prompt)) {
			return undefined;
		}
		const index = this.requestIndex(full.agents);
		return (index >= 0 ? full.rawByAgent.get(full.agents[index]) : undefined) ?? userMessage(prompt);
	}

	/** Todos, git status, and files written. The workspace context is already in the system prompt. */
	private async workspaceNow(messages: Message[]): Promise<string | undefined> {
		if (!this.workspaceRoot) {
			return undefined;
		}
		try {
			const snapshot = workspaceSnapshotFromMessages(messages);
			const text = (await rebuildWorkspaceNow({
				workspaceRoot: this.workspaceRoot,
				todos: snapshot.todos,
				filesWritten: snapshot.filesWritten,
				filesTouched: snapshot.filesTouched,
			})).trim();
			return text.length > 0 ? text : undefined;
		} catch (err) {
			this.log(`[CodingAgent] workspace-now reload failed: ${errorText(err)}`);
			return undefined;
		}
	}

	private async remember(messages: Message[]): Promise<void> {
		const fresh = messages.filter(message => !isSessionSummary(message)).map(message => cloneMessage(message));
		if (this.archive.length === 0) {
			this.archive = fresh;
		} else {
			const seen = new Set(this.archive.map(messageSignature));
			for (const message of fresh) {
				const key = messageSignature(message);
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				this.archive.push(message);
			}
		}
		await this.writeArchive();
	}

	private async writeArchive(): Promise<void> {
		if (!this.workspaceRoot || !this.sessionId || this.archive.length === 0) {
			return;
		}
		const file = sessionLogPath(this.workspaceRoot, this.sessionId);
		try {
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, serializeSessionLog(this.archive.map(message => this.archiveMessage(message))), 'utf8');
		} catch (err) {
			this.log(`[CodingAgent] session archive write failed: ${errorText(err)}`);
		}
	}
}

interface ConvertedPrompt {
	readonly system: Raw.ChatMessage[];
	readonly agents: Message[];
	readonly rawByAgent: Map<Message, Raw.ChatMessage>;
	readonly systemText: string;
	/** The `<turnContext>` blocks, which `agents` leave out. */
	readonly contextText: string;
}

interface CompactedHistory {
	/** Every tool call of the history this replaces. */
	readonly calls: ReadonlySet<string>;
	/** Messages that stood after the last of those calls. */
	readonly trailing: ReadonlySet<string>;
	readonly now: string | undefined;
	/** The summary and the messages kept word for word. */
	readonly messages: readonly Raw.ChatMessage[];
}

function withoutTaskState(messages: Raw.ChatMessage[]): Raw.ChatMessage[] {
	return messages.map(message => {
		const part = message.role === Raw.ChatRole.Tool && Array.isArray(message.content) ? message.content.at(-1) : undefined;
		if (message.role !== Raw.ChatRole.Tool || part?.type !== Raw.ChatCompletionContentPartKind.Text || !part.text.startsWith('\n\n[Task state]')) {
			return message;
		}
		return { ...message, content: message.content.slice(0, -1) };
	});
}

function messageCallIds(message: Raw.ChatMessage): string[] {
	if (message.role === Raw.ChatRole.Tool) {
		return message.toolCallId ? [message.toolCallId] : [];
	}
	return message.role === Raw.ChatRole.Assistant ? (message.toolCalls ?? []).map(call => call.id) : [];
}

function promptChars(converted: ConvertedPrompt, reasoning: string): number {
	return converted.systemText.length + converted.contextText.length + reasoning.length + converted.agents.reduce((sum, message) => sum + messageChars(message), 0);
}

function callIds(messages: readonly Raw.ChatMessage[]): Set<string> {
	return new Set(messages.flatMap(messageCallIds));
}

function lastCallIndex(messages: readonly Raw.ChatMessage[], calls: ReadonlySet<string>): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		if (messageCallIds(messages[index]).some(id => calls.has(id))) {
			return index;
		}
	}
	return -1;
}

function convertPrompt(messages: readonly Raw.ChatMessage[]): ConvertedPrompt {
	const system: Raw.ChatMessage[] = [];
	const agents: Message[] = [];
	const rawByAgent = new Map<Message, Raw.ChatMessage>();
	const systemBits: string[] = [];
	const contextBits: string[] = [];
	for (const raw of messages) {
		if (raw.role === Raw.ChatRole.System) {
			system.push(raw);
			systemBits.push(messageText(raw));
			continue;
		}
		const agent = toAgentMessage(raw);
		if (!agent) {
			continue;
		}
		const context = messageTurnContext(raw);
		if (context) {
			contextBits.push(context);
			agent.content = withoutTurnContext(agent.content);
		}
		agents.push(agent);
		rawByAgent.set(agent, raw);
	}
	return { system, agents, rawByAgent, systemText: systemBits.join('\n'), contextText: contextBits.join('\n') };
}

function toAgentMessage(raw: Raw.ChatMessage): Message | undefined {
	const role = raw.role === Raw.ChatRole.User ? 'user'
		: raw.role === Raw.ChatRole.Assistant ? 'assistant'
		: raw.role === Raw.ChatRole.Tool ? 'tool'
		: undefined;
	if (!role) {
		return undefined;
	}
	const message: Message = { role, content: messageText(raw) };
	if ('name' in raw && typeof raw.name === 'string' && raw.name) {
		message.name = raw.name;
	}
	if (raw.role === Raw.ChatRole.Tool && raw.toolCallId) {
		message.toolCallId = raw.toolCallId.split('__vscode-')[0];
	}
	if (raw.role === Raw.ChatRole.Assistant && raw.toolCalls?.length) {
		message.toolCalls = raw.toolCalls.map(call => {
			const record = call as { id?: string; function?: { name?: string; arguments?: string }; name?: string; arguments?: string };
			const args = record.function?.arguments ?? record.arguments ?? '{}';
			return {
				id: (record.id ?? '').split('__vscode-')[0],
				name: record.function?.name || record.name || '',
				input: parseInput(args),
			};
		});
	}
	return message;
}

/** The reasoning text that is sent back with the assistant messages. It is not part of their visible content. */
function replayedReasoning(messages: readonly Raw.ChatMessage[]): string {
	const texts: string[] = [];
	for (const message of messages) {
		if (message.role !== Raw.ChatRole.Assistant) {
			continue;
		}
		for (const part of message.content) {
			const thinking = part.type === Raw.ChatCompletionContentPartKind.Opaque ? rawPartAsThinkingData(part) : undefined;
			if (thinking?.text) {
				texts.push(Array.isArray(thinking.text) ? thinking.text.join('') : thinking.text);
			}
		}
	}
	return texts.join('');
}

function toolResultIds(messages: readonly Message[]): string[] {
	return messages.flatMap(message => message.role === 'tool' && message.toolCallId ? [message.toolCallId] : []);
}

function messageText(message: Raw.ChatMessage): string {
	if (!('content' in message) || message.content === undefined) {
		return '';
	}
	return getTextPart(message.content);
}

function compactCommandFrom(messages: readonly Message[]): { focus: string; fold: boolean } | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role !== 'user' || isSessionSummary(message)) {
			continue;
		}
		return parseCompactCommand(message.content);
	}
	return undefined;
}

function dropTrailingCompactCommand(messages: Message[]): Message[] {
	const last = messages.at(-1);
	if (last?.role === 'user' && parseCompactCommand(last.content)) {
		return messages.slice(0, -1);
	}
	return messages;
}

function userMessage(text: string): Raw.ChatMessage {
	return { role: Raw.ChatRole.User, content: [toTextPart(text)] };
}

function systemMessage(text: string): Raw.ChatMessage {
	return { role: Raw.ChatRole.System, content: [toTextPart(text)] };
}

function summaryHead(head: Message[], tail: Message[]): Message[] {
	const latest = [...tail].reverse().find(message => message.role === 'user' && !isSessionSummary(message));
	if (!latest || head.includes(latest)) {
		return head;
	}
	return [...head, latest];
}

/** Where the reuse guard reads the workspace's components from. Replaced in tests. */
type ComponentCatalogProvider = (root: string) => Promise<readonly CatalogEntry[]>;

const CATALOG_WAIT_MS = 2_500;

const indexComponentCatalog: ComponentCatalogProvider = async root => {
	const { ensureWorkspaceCodeIndex } = await import('./workspaceSearchIndex');
	const load = ensureWorkspaceCodeIndex(root).then(store => catalogFromIndex(store.intel));
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<CatalogEntry[]>(resolve => { timer = setTimeout(() => resolve([]), CATALOG_WAIT_MS); });
	try {
		return await Promise.race([load, limit]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
};

let componentCatalogProvider: ComponentCatalogProvider = indexComponentCatalog;

/** Test hook: swap the catalog source. Pass undefined to restore the index-backed one. */
export function setComponentCatalogProviderForTests(provider: ComponentCatalogProvider | undefined): void {
	componentCatalogProvider = provider ?? indexComponentCatalog;
}

function parseToolInput(args: string): { input: unknown; command?: string; path?: string } {
	const input = parseInput(args);
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		return { input };
	}
	const record = input as Record<string, unknown>;
	const command = typeof record.command === 'string' ? record.command : undefined;
	const path = typeof record.path === 'string' ? record.path
		: typeof record.filePath === 'string' ? record.filePath
		: undefined;
	return { input, command, path };
}

function parseInput(args: string): unknown {
	try {
		return JSON.parse(args);
	} catch {
		return args;
	}
}

function cloneMessage(message: Message): Message {
	return {
		...message,
		toolCalls: message.toolCalls?.map(call => ({ ...call })),
	};
}

function messageSignature(message: Message): string {
	const calls = (message.toolCalls ?? []).map(call => `${call.id}:${call.name}`).join(',');
	return `${message.role}\0${message.toolCallId ?? ''}\0${message.name ?? ''}\0${calls}\0${message.content}`;
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function isMissingFile(err: unknown): boolean {
	const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: string }).code : undefined;
	return code === 'ENOENT' || /ENOENT|no such file/i.test(errorText(err));
}

/** Thrown tool errors and the short failure strings Copilot tools return. File bodies are not failures. */
export function codingAgentToolResultFailed(text: string, explicitFailure: boolean): boolean {
	if (explicitFailure) {
		return true;
	}
	const head = text.trim().slice(0, 400);
	if (!head) {
		return false;
	}
	if (/^(?:ERROR\b|Error:|Applying patch failed|String replacement failed|No cached output\b|read_cached_output requires\b|required tool_call hook failed|beforeReadFile blocked|subagentStart blocked)/i.test(head)) {
		return true;
	}
	if (/\bwas blocked by a hook\b/.test(head) && head.length < 400) {
		return true;
	}
	return head.length < 500 && head.includes('Please check your input and try again.');
}

/**
 * What to tell the model with the retry when its own reply was incomplete, for example a tool call it did not close.
 * Undefined for other errors: then the same request is sent again.
 */
export function brokenReplyNudge(response: ChatResponse): string | undefined {
	const reason = 'reason' in response ? `${response.reason ?? ''}` : '';
	const streamBroke = response.type === ChatFetchResponseType.Unknown && reason === RESPONSE_CONTAINED_NO_CHOICES;
	return streamBroke || UNREADABLE_CALL.test(reason) ? BROKEN_REPLY_NUDGE : undefined;
}

/** Provider retry class for the metrics line. The response body is not copied. */
export function codingAgentRetryClass(response: ChatResponse): string {
	if (isCodingAgentContextOverflow(response)) {
		return 'overflow';
	}
	const reason = 'reason' in response ? `${response.reason ?? ''}` : '';
	if (/\b401\b|\b403\b|unauthorized/i.test(reason)) {
		return 'auth';
	}
	switch (response.type) {
		case ChatFetchResponseType.RateLimited:
		case ChatFetchResponseType.QuotaExceeded:
		case ChatFetchResponseType.NetworkError:
		case ChatFetchResponseType.Failed:
		case ChatFetchResponseType.Unknown:
		case ChatFetchResponseType.NotFound:
		case ChatFetchResponseType.BadRequest:
		case ChatFetchResponseType.AgentFailedDependency:
			return 'retryable';
		case ChatFetchResponseType.AgentUnauthorized:
			return 'auth';
		case ChatFetchResponseType.Filtered:
		case ChatFetchResponseType.PromptFiltered:
		case ChatFetchResponseType.Refusal:
			return 'filtered';
		case ChatFetchResponseType.Length:
			return 'output_limit';
		default:
			return 'none';
	}
}

const TOOL_PATH_KEYS = new Set(['path', 'filePath', 'file', 'uri', 'target_file', 'notebookPath']);
const TOOL_SKIP_KEYS = new Set(['command', 'oldString', 'newString', 'content', 'query', 'body', 'explanation', 'text', 'prompt', 'arguments', 'stdout', 'stderr', 'replacement', 'replacements']);

/** Paths named by a tool call. Skips command text and edit bodies. Patch headers are file names only. */
export function toolTouchedPaths(input: unknown): string[] {
	const found: string[] = [];
	walkToolPaths(input, 0, found);
	return found;
}

function walkToolPaths(value: unknown, depth: number, found: string[]): void {
	if (depth > 5 || value === null || value === undefined) {
		return;
	}
	if (typeof value === 'string' || typeof value !== 'object') {
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			walkToolPaths(item, depth + 1, found);
		}
		return;
	}
	for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
		if (key === 'input' || key === 'patch') {
			if (typeof child === 'string') {
				found.push(...patchFilePaths(child));
			}
			continue;
		}
		if (key === 'replacements' && Array.isArray(child)) {
			for (const item of child) {
				walkToolPaths(item, depth + 1, found);
			}
			continue;
		}
		if (TOOL_SKIP_KEYS.has(key)) {
			continue;
		}
		if (TOOL_PATH_KEYS.has(key) && typeof child === 'string' && child.trim()) {
			found.push(child.trim());
			continue;
		}
		walkToolPaths(child, depth + 1, found);
	}
}

function patchFilePaths(text: string): string[] {
	const paths: string[] = [];
	for (const match of text.matchAll(/^\*\*\*\s+(?:Update|Add|Delete) File:\s+(.+?)\s*$/gm)) {
		const file = match[1]?.trim();
		if (file) {
			paths.push(file);
		}
	}
	for (const match of text.matchAll(/^\*\*\*\s+Move to:\s+(.+?)\s*$/gm)) {
		const file = match[1]?.trim();
		if (file) {
			paths.push(file);
		}
	}
	return paths;
}

function absoluteInsideWorkspace(root: string, filePath: string): string | undefined {
	const trimmed = filePath.trim();
	if (!trimmed || trimmed.includes('\n') || trimmed.includes('\0')) {
		return undefined;
	}
	const absolute = path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(root, trimmed);
	const relative = path.relative(root, absolute);
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	return absolute;
}

function coreToolCallId(id: string): string {
	return id.split('__vscode-')[0];
}

async function readUserTree(root: string): Promise<Array<{ path: string; text: string }>> {
	const files: Array<{ path: string; text: string }> = [];
	const walk = async (folder: string) => {
		if (files.length >= 80) {
			return;
		}
		let names: string[] = [];
		try {
			names = await readdir(folder);
		} catch {
			return;
		}
		for (const name of names) {
			if (files.length >= 80 || name === 'node_modules' || name === '.next' || name === 'dist' || name === '.git') {
				continue;
			}
			const full = path.join(folder, name);
			const info = await stat(full).catch(() => undefined);
			if (!info) {
				continue;
			}
			if (info.isDirectory()) {
				await walk(full);
			} else if (/\.(tsx|jsx|ts|js)$/.test(name)) {
				const text = await readFile(full, 'utf8').catch(() => '');
				files.push({ path: path.relative(root, full).split(path.sep).join('/'), text });
			}
		}
	};
	await walk(root);
	return files;
}
