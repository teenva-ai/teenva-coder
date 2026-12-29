/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as l10n from '@vscode/l10n';
import { Raw } from '@vscode/prompt-tsx';
import type { CancellationToken, ChatRequest, ChatResponseProgressPart, ChatResponseReferencePart, ChatResponseStream, ChatResult, LanguageModelToolInformation, Progress } from 'vscode';
import { IAuthenticationChatUpgradeService } from '../../../platform/authentication/common/authenticationUpgrade';
import { IChatDebugFileLoggerService } from '../../../platform/chat/common/chatDebugFileLoggerService';
import { IChatHookService, SessionStartHookInput, SessionStartHookOutput, StopHookInput, StopHookOutput, SubagentStartHookInput, SubagentStartHookOutput, SubagentStopHookInput, SubagentStopHookOutput } from '../../../platform/chat/common/chatHookService';
import { FetchStreamSource, IResponsePart } from '../../../platform/chat/common/chatMLFetcher';
import { CanceledResult, ChatFetchResponseType, ChatLocation, ChatResponse, isVisionAttachmentInaccessibleError } from '../../../platform/chat/common/commonTypes';
import { toTextPart } from '../../../platform/chat/common/globalStringUtils';
import { IHistoricalTurn, ISessionTranscriptService, ToolRequest } from '../../../platform/chat/common/sessionTranscriptService';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { isAnthropicFamily, isGeminiFamily } from '../../../platform/endpoint/common/chatModelCapabilities';
import { IEndpointProvider } from '../../../platform/endpoint/common/endpointProvider';
import { rawPartAsThinkingData } from '../../../platform/endpoint/common/thinkingDataContainer';
import { IGitService } from '../../../platform/git/common/gitService';
import { IIgnoreService } from '../../../platform/ignore/common/ignoreService';
import { ILogService } from '../../../platform/log/common/logService';
import { ICopilotToolCall, isOpenAIContextManagementResponse, OpenAiFunctionDef } from '../../../platform/networking/common/fetch';
import { IChatEndpoint, IMakeChatRequestOptions } from '../../../platform/networking/common/networking';
import { nanoAiuToCredits, OpenAIContextManagementResponse } from '../../../platform/networking/common/openai';
import { CopilotChatAttr, emitAgentTurnEvent, emitSessionStartEvent, GenAiAttr, GenAiMetrics, GenAiOperationName, GenAiProviderName, GitHubCopilotAttr, normalizeResponseModel, resolveWorkspaceOTelMetadata, StdAttr, stringifyToolDefinitionsForOTel, truncateForOTel, workspaceMetadataToOTelAttributes } from '../../../platform/otel/common/index';
import { IOTelService, ISpanHandle, SpanKind, SpanStatusCode } from '../../../platform/otel/common/otelService';
import { agentIdentityAttributes } from '../../../platform/otel/common/otelIdentity';
import { IAuthenticationService } from '../../../platform/authentication/common/authentication';
import { IRequestLogger } from '../../../platform/requestLogger/common/requestLogger';
import { getCurrentCapturingToken } from '../../../platform/requestLogger/node/requestLogger';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry';
import { computePromptTokenDetails } from '../../../platform/tokenizer/node/promptTokenDetails';
import { asThinkingOriginApi } from '../../../platform/thinking/common/thinking';
import { tryFinalizeResponseStream } from '../../../util/common/chatResponseStreamImpl';
import { ChatExtPerfMark, markChatExt } from '../../../util/common/performance';
import { DeferredPromise, raceCancellation, timeout } from '../../../util/vs/base/common/async';
import { CancellationTokenSource } from '../../../util/vs/base/common/cancellation';
import { CancellationError, isCancellationError } from '../../../util/vs/base/common/errors';
import { Emitter } from '../../../util/vs/base/common/event';
import { stringHash } from '../../../util/vs/base/common/hash';
import { Disposable, IDisposable } from '../../../util/vs/base/common/lifecycle';
import { Mutable } from '../../../util/vs/base/common/types';
import { URI } from '../../../util/vs/base/common/uri';
import { generateUuid } from '../../../util/vs/base/common/uuid';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { ChatResponsePullRequestPart, LanguageModelDataPart, LanguageModelDataPart2, LanguageModelPartAudience, LanguageModelTextPart, LanguageModelTextPart2, LanguageModelToolResult2, MarkdownString } from '../../../vscodeTypes';
import { InteractionOutcomeComputer } from '../../inlineChat/node/promptCraftingTypes';
import { ChatVariablesCollection } from '../../prompt/common/chatVariablesCollection';
import { Conversation, IResultMetadata, ResponseStreamParticipant, TurnStatus, TurnTokenUsageMetadata } from '../../prompt/common/conversation';
import { getSubAgentInvocationId, IBuildPromptContext, InternalToolReference, IToolCall, IToolCallRound } from '../../prompt/common/intents';
import { cancelText, IToolCallIterationIncrease } from '../../prompt/common/specialRequestTypes';
import { setGitHubCopilotRequestTeForRound, ThinkingDataItem, ToolCallRound } from '../../prompt/common/toolCallRound';
import { IBuildPromptResult, IResponseProcessor } from '../../prompt/node/intents';
import { PseudoStopStartResponseProcessor } from '../../prompt/node/pseudoStartStopConversationCallback';
import { ResponseProcessorContext } from '../../prompt/node/responseProcessorContext';
import { SummarizedConversationHistoryMetadata } from '../../prompts/node/agent/summarizedConversationHistory';
import { ToolFailureEncountered, ToolResultMetadata } from '../../prompts/node/panel/toolCalling';
import { getToolName, ToolName } from '../../tools/common/toolNames';
import { IToolsService, ToolCallCancelledError } from '../../tools/common/toolsService';
import { ReadFileParams } from '../../tools/node/readFileTool';
import { isHookAbortError, processHookResults } from './hookResultProcessor';
import { useCopilotAgentLoop } from '../../teenvaAgent/copilotLoopSetting';
import { fallbackModelFor, retryDelayMs, retryNotice, shouldRetryTransient } from '../../teenvaAgent/codingAgentRetryPolicy';
import { teenvaFallbackModel } from '../../teenvaAgent/teenvaSettings';
import { roundTimingFields, type RoundTimingFields } from '../../../../../../teenva-agent/src/turn-timing.ts';
import { withFinalAnswer } from '../../../../../../teenva-agent/src/finish-guard.ts';
import { FRESH_REVIEW_ANSWER_NOW } from '../../../../../../teenva-agent/src/fresh-review.ts';
import { brokenReplyNudge, CACHED_OUTPUT_TOOL, CACHED_OUTPUT_TOOL_NAME, codingAgentOverflowStop, codingAgentRetryClass, codingAgentToolResultFailed, createCodingAgentTurn, EMPTY_TURN_NUDGE, isCodingAgentContextOverflow, isEmptyAgentTurn, OUTPUT_LIMIT_NUDGE, type CodingAgentTurn, type ReviewTools } from '../../teenvaAgent/codingAgentLoopPolicy';

export const enum ToolCallLimitBehavior {
	Confirm,
	Stop,
}

export interface IToolCallingLoopOptions {
	conversation: Conversation;
	toolCallLimit: number;
	/**
	 * What to do when the limit is hit. Defaults to {@link ToolCallLimitBehavior.Stop}.
	 * If set to confirm you can use {@link isToolCallLimitCancellation} and
	 * {@link isToolCallIterationIncrease} to get followup data.
	 */
	onHitToolCallLimit?: ToolCallLimitBehavior;
	/**
	 * "mixins" that can be used to wrap the response stream.
	 */
	streamParticipants?: ResponseStreamParticipant[];
	/**
	 * Optional custom response stream processor.
	 */
	responseProcessor?: IResponseProcessor;
	/** Context for the {@link InteractionOutcomeComputer} */
	interactionContext?: URI;
	/**
	 * The current chat request
	 */
	request: ChatRequest;
	/**
	 * Enables deterministic Voice Mode progress for the top-level Agent loop.
	 */
	enableVoiceProgress?: boolean;
	/**
	 * A getter that returns true if VS Code has requested the extension to
	 * gracefully yield. When set, it's likely that the editor will immediately
	 * follow up with a new request in the same conversation.
	 */
	yieldRequested?: () => boolean;
}

export interface IToolCallingResponseEvent {
	response: ChatResponse;
	interactionOutcome: InteractionOutcomeComputer;
	toolCalls: IToolCall[];
}

export interface IToolCallingBuiltPromptEvent {
	result: IBuildPromptResult;
	tools: LanguageModelToolInformation[];
}

export type ToolCallingLoopFetchOptions = Required<Pick<IMakeChatRequestOptions, 'messages' | 'finishedCb' | 'requestOptions' | 'userInitiatedRequest' | 'turnId'>> & Pick<IMakeChatRequestOptions, 'modelCapabilities' | 'summarizedAtRoundId' | 'topLevelTurnId' | 'customMetadata'> & { iterationNumber: number; isKeepAliveProbe?: boolean };

interface StartHookResult {
	/**
	 * Additional context to add to the agent's context, if any.
	 */
	readonly additionalContext?: string;
}

interface StopHookResult {
	/**
	 * Whether the agent should continue (not stop).
	 */
	readonly shouldContinue: boolean;
	/**
	 * The reasons the agent should continue, if shouldContinue is true.
	 * Multiple hooks may block with different reasons.
	 */
	readonly reasons?: readonly string[];
}

interface SubagentStartHookResult {
	/**
	 * Additional context to add to the subagent's context, if any.
	 */
	readonly additionalContext?: string;
}

interface SubagentStopHookResult {
	/**
	 * Whether the subagent should continue (not stop).
	 */
	readonly shouldContinue: boolean;
	/**
	 * The reasons the subagent should continue, if shouldContinue is true.
	 * Multiple hooks may block with different reasons.
	 */
	readonly reasons?: readonly string[];
}

type VoiceProgressPhase = 'investigating' | 'planning' | 'editing' | 'validating' | 'recovering';

interface VoiceProgressToolInput {
	readonly stage: VoiceProgressPhase;
	readonly summary: string;
}

type VoiceProgressToolInputResult = { readonly input: VoiceProgressToolInput } | { readonly error: string };

const voiceProgressPhases = new Set<VoiceProgressPhase>(['investigating', 'planning', 'editing', 'validating', 'recovering']);
const voiceProgressSummaryMaxLength = 240;
const unsafeVoiceProgressSummaryPattern = /[`*_#\[\]<>]|(?:https?:\/\/|file:\/\/)|(?:^|\s)(?:\.{0,2}[\\/]|[A-Za-z]:\\)|\b[\w.-]+\/[\w./-]+\b|\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|\b(?:gh[pousr]_|AKIA)[A-Za-z0-9_-]+|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b|\b[0-9a-f]{32,}\b/i;

const editingToolNames = new Set<string>([
	ToolName.ApplyPatch,
	ToolName.CreateDirectory,
	ToolName.CreateFile,
	ToolName.CreateNewJupyterNotebook,
	ToolName.EditFile,
	ToolName.EditNotebook,
	ToolName.MultiReplaceString,
	ToolName.ReplaceString,
]);

const validationToolNames = new Set<string>([
	ToolName.CoreCreateAndRunTask,
	ToolName.CoreRunTask,
	ToolName.CoreRunTest,
	ToolName.GetErrors,
	ToolName.RunNotebookCell,
]);

const investigatingToolNames = new Set<string>([
	ToolName.Codebase,
	ToolName.VSCodeAPI,
	ToolName.FindFiles,
	ToolName.FindTextInFiles,
	ToolName.ReadFile,
	ToolName.ViewImage,
	ToolName.ListDirectory,
	ToolName.GetScmChanges,
	ToolName.ReadProjectStructure,
	ToolName.SearchWorkspaceSymbols,
	ToolName.GetNotebookSummary,
	ToolName.ReadCellOutput,
	ToolName.FetchWebPage,
	ToolName.FindTestFiles,
	ToolName.GithubSemanticRepoSearch,
	ToolName.GithubTextSearch,
	ToolName.SearchSubagent,
	ToolName.ExploreSubagent,
	ToolName.CoreRunSubagent,
	ToolName.ToolSearch,
	ToolName.CoreReadPage,
	ToolName.CoreScreenshotPage,
]);

const planningToolNames = new Set<string>([
	ToolName.CoreManageTodoList,
	ToolName.CoreReviewPlan,
	ToolName.CoreAskQuestions,
]);

function isEditingTool(name: string): boolean {
	return editingToolNames.has(getToolName(name));
}

function isCodingAgentReadTool(name: string): boolean {
	const toolName = getToolName(name);
	return toolName === ToolName.ReadFile
		|| toolName === ToolName.ViewImage
		|| toolName === ToolName.ReadCellOutput
		|| toolName === 'read_files';
}

function isCodingAgentSubagentTool(name: string): boolean {
	const toolName = getToolName(name);
	return toolName === ToolName.ExploreSubagent
		|| toolName === ToolName.SearchSubagent
		|| toolName === ToolName.ExecutionSubagent
		|| toolName === ToolName.CoreRunSubagent;
}

function isCachedOutputTool(name: string): boolean {
	return getToolName(name) === CACHED_OUTPUT_TOOL_NAME || name === CACHED_OUTPUT_TOOL_NAME;
}

function isInvestigatingTool(name: string): boolean {
	const toolName = getToolName(name);
	return investigatingToolNames.has(toolName) || /(?:^|_)(?:explore|find|grep|inspect|list|read|search)(?:_|$)/i.test(toolName);
}

function isPlanningTool(name: string): boolean {
	const toolName = getToolName(name);
	return planningToolNames.has(toolName) || /(?:askQuestions|artifact|plan|todo)/i.test(toolName);
}

function isValidationToolCall(call: IToolCall): boolean {
	const name = getToolName(call.name);
	if (validationToolNames.has(name)) {
		return true;
	}
	return name === ToolName.CoreRunInTerminal && /\b(?:build|check|compile|lint|test|typecheck)\b/i.test(call.arguments);
}

function isVoiceProgressPhase(value: string): value is VoiceProgressPhase {
	return voiceProgressPhases.has(value as VoiceProgressPhase);
}

function parseVoiceProgressToolInput(argumentsJson: string): VoiceProgressToolInputResult {
	let value: unknown;
	try {
		value = JSON.parse(argumentsJson);
	} catch {
		return { error: 'the input must be valid JSON' };
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return { error: 'the input must be an object' };
	}
	const input = value as Record<string, unknown>;
	if (Object.keys(input).some(key => key !== 'stage' && key !== 'summary')) {
		return { error: 'only stage and summary are allowed' };
	}
	if (typeof input.stage !== 'string' || !isVoiceProgressPhase(input.stage)) {
		return { error: 'stage must be investigating, planning, editing, validating, or recovering' };
	}
	if (typeof input.summary !== 'string') {
		return { error: 'summary must be a string' };
	}
	const summary = input.summary.replace(/\s+/g, ' ').trim();
	if (!summary) {
		return { error: 'summary must not be empty' };
	}
	if (summary.length > voiceProgressSummaryMaxLength) {
		return { error: `summary must be at most ${voiceProgressSummaryMaxLength} characters` };
	}
	if (unsafeVoiceProgressSummaryPattern.test(summary)) {
		return { error: 'summary must use plain speech without markdown, paths, commands, identifiers, URLs, or secrets' };
	}
	return { input: { stage: input.stage, summary } };
}

function getVoiceProgressMessage(phase: VoiceProgressPhase, requestId: string): string {
	let variants: readonly string[];
	switch (phase) {
		case 'investigating':
			variants = [
				l10n.t("I'm tracing the relevant code now."),
				l10n.t("I'm looking through the code to find the right path."),
				l10n.t("I'm investigating how this fits together."),
			];
			break;
		case 'planning':
			variants = [
				l10n.t("I've got the context. I'm working out the approach."),
				l10n.t("I'm mapping out the cleanest change now."),
				l10n.t("I've found the path. I'm planning the update."),
			];
			break;
		case 'editing':
			variants = [
				l10n.t("Found the spot. I'm making the change now."),
				l10n.t("There it is. I'm updating the code."),
				l10n.t("I've got the change point. Making the edit now."),
			];
			break;
		case 'validating':
			variants = [
				l10n.t("Nice, that's in. I'm checking it now."),
				l10n.t("The update's ready. I'm putting it through its checks."),
				l10n.t("Good progress. I'm verifying everything now."),
			];
			break;
		case 'recovering':
			variants = [
				l10n.t("That hit a snag. I'm switching approaches."),
				l10n.t("Small detour. I'm trying a better route."),
				l10n.t("Not quite. I've got another angle to try."),
			];
			break;
	}
	const index = (stringHash(`${requestId}:${phase}`, 0) >>> 0) % variants.length;
	return variants[index];
}

/**
 * Formats a hook context message from blocking reasons.
 * @param reasons The reasons hooks blocked the agent from stopping
 * @returns A formatted message for the model to address the requirements
 */
function formatHookContext(reasons: readonly string[]): string {
	if (reasons.length === 1) {
		return `You were about to complete but a hook blocked you with the following message: "${reasons[0]}". Please address this requirement before completing.`;
	}
	const formattedReasons = reasons.map((reason, i) => `${i + 1}. ${reason}`).join('\n');
	return `You were about to complete but multiple hooks blocked you with the following messages:\n${formattedReasons}\n\nPlease address all of these requirements before completing.`;
}

/**
 * This is a base class that can be used to implement a tool calling loop
 * against a model. It requires only that you build a prompt and is decoupled
 * from intents (i.e. the {@link DefaultIntentRequestHandler}), allowing easier
 * programmatic use.
 */
export abstract class ToolCallingLoop<TOptions extends IToolCallingLoopOptions = IToolCallingLoopOptions> extends Disposable {
	private static NextToolCallId = Date.now();

	/** After this long the independent review is given up and the agent reviews its own work. */
	private static readonly CODING_AGENT_REVIEW_TIMEOUT_MS = 180_000;
	/** Limits on what the reviewer may read. After any of them it is asked to answer, so it still ends within the time above. */
	private static readonly CODING_AGENT_REVIEW_READING_MS = 100_000;
	private static readonly CODING_AGENT_REVIEW_ROUNDS = 8;
	private static readonly CODING_AGENT_REVIEW_CALLS_PER_ROUND = 8;
	private static readonly CODING_AGENT_REVIEW_READ_CHARS = 80_000;
	private static readonly VOICE_PROGRESS_TOOL_NAME = 'report_voice_progress';

	private toolCallResults: Record<string, LanguageModelToolResult2> = Object.create(null);
	private toolCallRounds: IToolCallRound[] = [];
	private stopHookReason: string | undefined;
	private additionalHookContext: string | undefined;
	private stopHookUserInitiated = false;
	private agentSpan: ISpanHandle | undefined;
	private chatSessionIdForTools: string | undefined;
	private toolsAvailableEmitted = false;
	private lastHeaderRequestId: string | undefined;
	private lastModelCallId: string | undefined;
	private readonly reportedVoiceProgress = new Set<VoiceProgressPhase>();

	/**
	 * Output-limit nudges appended in this turn. The turn stops after three.
	 * Stays at 0 when `teenva.agent.useCopilotLoop` is off.
	 */
	public codingAgentOutputLimitNudges = 0;
	private static readonly maxCodingAgentOutputLimitNudges = 3;
	/**
	 * Empty-stop nudges (model returned Success with no text and no tool calls).
	 * At most one per user turn so a stuck empty model cannot loop forever.
	 */
	public codingAgentEmptyNudges = 0;
	private static readonly maxCodingAgentEmptyNudges = 1;
	private codingAgentNudge: string | undefined;
	private codingAgentHardStop: string | undefined;
	private codingAgentStopReason: string | undefined;
	/** A finished summary ends the turn as completed, not as a failed request. */
	private codingAgentCleanStop = false;
	private codingAgentTurnState: CodingAgentTurn | undefined;
	private codingAgentResultIdsBeforeBuild = new Set<string>();
	private codingAgentPendingMetrics: { result: IToolCallSingleResult; retryClass: string; timing?: RoundTimingFields } | undefined;
	/** Timing of the round `runOne` just finished. Snapshotted into the pending metrics when queued. */
	private codingAgentRoundTiming: RoundTimingFields | undefined;
	private codingAgentPreviousFetchEnd: number | undefined;
	private codingAgentTurnFailed = false;

	/**
	 * Running total of Copilot credits across every model call in the current
	 * turn. Each fetch reports the credits for that single call, but the context
	 * usage widget and `IChatModel.sessionCost` treat the per-request value as the
	 * whole turn, so we accumulate here and emit the running total — mirroring the
	 * cumulative credits the agent host reports. Reset on the first iteration of a
	 * turn ({@link runOne} with `iterationNumber === 0`).
	 */
	private _accumulatedCopilotCredits: number | undefined;

	/**
	 * The full {@link ToolCallingLoopFetchOptions} from the most recent fetch.
	 * Probes reuse this wholesale (overriding only `messages` and `finishedCb`)
	 * so that the server-side prompt cache key — which includes tool schemas,
	 * model capabilities, and other request-shape fields — matches.
	 */
	private lastFetchOptions: ToolCallingLoopFetchOptions | undefined;

	/** Interval between keep-alive probes while buildPrompt is in flight. */
	private static readonly KEEP_ALIVE_INTERVAL_MS = 4 * 60 * 1000;

	public appendAdditionalHookContext(context: string): void {
		if (!context) {
			return;
		}
		this.additionalHookContext = this.additionalHookContext
			? `${this.additionalHookContext}\n${context}`
			: context;
	}

	private readonly _onDidBuildPrompt = this._register(new Emitter<{ result: IBuildPromptResult; tools: LanguageModelToolInformation[]; promptTokenLength: number; toolTokenCount: number }>());
	public readonly onDidBuildPrompt = this._onDidBuildPrompt.event;

	private readonly _onDidReceiveResponse = this._register(new Emitter<IToolCallingResponseEvent>());
	public readonly onDidReceiveResponse = this._onDidReceiveResponse.event;

	protected get currentToolCallRounds(): readonly IToolCallRound[] {
		return this.toolCallRounds;
	}

	private get turn() {
		return this.options.conversation.getLatestTurn();
	}

	protected get agentName(): string | undefined {
		return (this.options.request as { subAgentName?: string }).subAgentName
			?? (this.options.request as { participant?: string }).participant;
	}

	constructor(
		protected readonly options: TOptions,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IEndpointProvider private readonly _endpointProvider: IEndpointProvider,
		@ILogService protected readonly _logService: ILogService,
		@IRequestLogger private readonly _requestLogger: IRequestLogger,
		@IAuthenticationChatUpgradeService private readonly _authenticationChatUpgradeService: IAuthenticationChatUpgradeService,
		@ITelemetryService protected readonly _telemetryService: ITelemetryService,
		@IConfigurationService protected readonly _configurationService: IConfigurationService,
		@IExperimentationService protected readonly _experimentationService: IExperimentationService,
		@IChatHookService private readonly _chatHookService: IChatHookService,
		@ISessionTranscriptService protected readonly _sessionTranscriptService: ISessionTranscriptService,
		@IOTelService protected readonly _otelService: IOTelService,
		@IGitService private readonly _gitService: IGitService,
		@IAuthenticationService private readonly _authenticationService: IAuthenticationService,
	) {
		super();
	}

	/** Builds a prompt with the context. */
	protected abstract buildPrompt(buildPromptContext: IBuildPromptContext, progress: Progress<ChatResponseReferencePart | ChatResponseProgressPart>, token: CancellationToken): Promise<IBuildPromptResult>;

	/** Gets the tools that should be callable by the model. */
	protected abstract getAvailableTools(outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<LanguageModelToolInformation[]>;

	/** Creates the prompt context for the request. */
	protected createPromptContext(availableTools: LanguageModelToolInformation[], outputStream: ChatResponseStream | undefined): Mutable<IBuildPromptContext> {
		const { request } = this.options;
		const chatVariables = new ChatVariablesCollection(request.references);

		const isContinuation = this.turn.isContinuation || !!this.stopHookReason || !!this.codingAgentNudge;
		let query: string;
		let hasStopHookQuery = false;
		if (this.stopHookReason) {
			// Include the stop hook reason as a user message so the model knows what to do.
			// Wrap with context so the model understands it needs to take action.
			query = formatHookContext([this.stopHookReason]);
			this._logService.info(`[ToolCallingLoop] Using stop hook reason as query: ${query}`);
			this.stopHookReason = undefined; // Clear after use
			hasStopHookQuery = true;
		} else if (this.codingAgentNudge) {
			query = this.codingAgentNudge;
			this.codingAgentNudge = undefined;
			hasStopHookQuery = true;
		} else if (isContinuation) {
			query = 'Please continue';
		} else {
			query = this.turn.request.message;
		}
		// exclude turns from the history that errored due to prompt filtration
		const history = this.options.conversation.turns.slice(0, -1).filter(turn => turn.responseStatus !== TurnStatus.PromptFiltered);

		return {
			requestId: this.turn.id,
			query,
			history,
			toolCallResults: this.toolCallResults,
			toolCallRounds: this.toolCallRounds,
			editedFileEvents: this.options.request.editedFileEvents,
			request: this.options.request,
			stream: outputStream,
			conversation: this.options.conversation,
			chatVariables,
			tools: {
				toolReferences: request.toolReferences.map(InternalToolReference.from),
				toolInvocationToken: request.toolInvocationToken,
				availableTools
			},
			isContinuation,
			hasStopHookQuery,
			modeInstructions: this.options.request.modeInstructions2,
			additionalHookContext: this.additionalHookContext,
			parentHeaderRequestId: this.lastHeaderRequestId,
			parentModelCallId: this.lastModelCallId,
		};
	}

	protected abstract fetch(
		options: ToolCallingLoopFetchOptions,
		token: CancellationToken
	): Promise<ChatResponse>;

	/**
	 * The context window widget in chat input should represent only the parent
	 * request, so a subagent's token counts must stay isolated to avoid inflating
	 * the parent widget. Subagents still report their running credit (AIC) total
	 * separately (without token counts) so the subagent tool can show its own cost.
	 */
	private shouldReportUsageToContextWidget(): boolean {
		return !this.options.request.subAgentInvocationId;
	}

	/**
	 * Called before the loop stops to give hooks a chance to block the stop.
	 * @param input The stop hook input containing stop_hook_active flag
	 * @param outputStream The output stream for displaying messages
	 * @param token Cancellation token
	 * @returns Result indicating whether to continue and the reasons
	 */
	protected async executeStopHook(input: StopHookInput, sessionId: string, outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<StopHookResult> {
		try {
			const results = await this._chatHookService.executeHook('Stop', this.options.request.hooks, input, sessionId, token);

			const blockingReasons = new Set<string>();
			processHookResults({
				hookType: 'Stop',
				results,
				outputStream,
				logService: this._logService,
				onSuccess: (output) => {
					if (typeof output === 'object' && output !== null) {
						const hookOutput = output as StopHookOutput;
						const specific = hookOutput.hookSpecificOutput;
						this._logService.trace(`[ToolCallingLoop] Checking hook output: decision=${specific?.decision}, reason=${specific?.reason}`);
						if (specific?.decision === 'block' && specific.reason) {
							this._logService.trace(`[ToolCallingLoop] Stop hook blocked: ${specific.reason}`);
							blockingReasons.add(specific.reason);
						}
					}
				},
				// Collect errors as blocking reasons (stderr from exit code != 0)
				onError: (errorMessage) => {
					if (errorMessage) {
						this._logService.trace(`[ToolCallingLoop] Stop hook error collected as blocking reason: ${errorMessage}`);
						blockingReasons.add(errorMessage);
					}
				},
			});

			if (blockingReasons.size > 0) {
				return { shouldContinue: true, reasons: [...blockingReasons] };
			}
			return { shouldContinue: false };
		} catch (error) {
			if (isHookAbortError(error)) {
				throw error;
			}
			this._logService.error('[ToolCallingLoop] Error executing Stop hook', error);
			return { shouldContinue: false };
		}
	}

	/**
	 * Shows a message when the stop hook blocks the agent from stopping.
	 * Override in subclasses to customize the display.
	 * @param outputStream The output stream for displaying messages
	 * @param reasons The reasons the stop hook blocked stopping
	 */
	protected showStopHookBlockedMessage(outputStream: ChatResponseStream | undefined, reasons: readonly string[]): void {
		if (outputStream) {
			if (reasons.length === 1) {
				outputStream.hookProgress('Stop', reasons[0]);
			} else {
				const formattedReasons = reasons.map((r, i) => `${i + 1}. ${r}`).join('\n');
				outputStream.hookProgress('Stop', formattedReasons);
			}
		}
		this._logService.trace(`[ToolCallingLoop] Stop hook blocked stopping: ${reasons.join('; ')}`);
	}

	private static readonly MAX_AUTOPILOT_RETRIES = 3;
	private static readonly MAX_AUTOPILOT_ITERATIONS = 3;
	private autopilotRetryCount = 0;
	private autopilotIterationCount = 0;

	private taskCompleted = false;
	private autopilotStopHookActive = false;
	private autopilotProgressDeferred: DeferredPromise<void> | undefined;
	/**
	 * Short, user-facing reason for the most recent goal-mode continuation. Set
	 * by {@link shouldAutopilotContinue} on each call (or cleared if no reason
	 * is available) so the caller can surface it in the progress spinner.
	 */
	private autopilotLastUserReason: string | undefined;

	/**
	 * Autopilot stop hook. In standard Autopilot the model signals completion by calling
	 * `task_complete`; if it stops without doing so we nudge it to keep going. In Advanced
	 * Autopilot (`chat.autopilot.advanced.enabled`) completion is judged by the goal
	 * classifier instead and `task_complete` is ignored as a stop signal — see
	 * {@link advancedAutopilotContinue}. Returns a continuation message or `undefined` to
	 * let the loop stop.
	 */
	protected async shouldAutopilotContinue(result: IToolCallSingleResult, token: CancellationToken): Promise<string | undefined> {
		this.autopilotLastUserReason = undefined;

		const advancedAutopilotEnabled = this._configurationService.getNonExtensionConfig<boolean>('chat.autopilot.advanced.enabled') === true;

		// Advanced Autopilot delegates the completion decision entirely to the goal
		// classifier. The model's `task_complete` call is intentionally NOT treated as a
		// stop signal here — the loop only stops when the classifier agrees the original
		// request has been satisfied (or a hard safety cap is reached).
		if (advancedAutopilotEnabled) {
			return this.advancedAutopilotContinue(result, token);
		}

		if (this.taskCompleted) {
			this._logService.info('[ToolCallingLoop] Autopilot: task_complete was called, stopping');
			return undefined;
		}

		// might have called task_complete alongside other tools in an earlier round
		const calledTaskComplete = this.toolCallRounds.some(
			round => round.toolCalls.some(tc => tc.name === ToolName.CoreTaskComplete)
		);
		if (calledTaskComplete) {
			this.taskCompleted = true;
			this._logService.info('[ToolCallingLoop] Autopilot: task_complete found in history, stopping');
			return undefined;
		}

		// If the model produced a substantive text response with no tool calls, treat it
		// as a final summary and let the loop stop. Nudging in this case typically just
		// wastes a turn — the model considers itself done. The user can always continue
		// the conversation if it wasn't.
		// Empty replies are handled earlier in `_runLoop` via EMPTY_TURN_NUDGE (all modes).
		if (result.round.toolCalls.length === 0 && result.round.response.trim().length > 0) {
			this._logService.info('[ToolCallingLoop] Autopilot: model produced a text-only response, treating as done');
			return undefined;
		}

		// safety valve — only give up after exhausting all continuation attempts
		if (this.autopilotIterationCount >= ToolCallingLoop.MAX_AUTOPILOT_ITERATIONS) {
			this._logService.info(`[ToolCallingLoop] Autopilot: hit max iterations (${ToolCallingLoop.MAX_AUTOPILOT_ITERATIONS}), letting it stop`);
			return undefined;
		}

		// If we already nudged once and the model still produced no tool calls, the model
		// is effectively done — further nudges just waste tokens. Bail out and let the
		// loop stop.
		if (this.autopilotStopHookActive && result.round.toolCalls.length === 0) {
			this._logService.info('[ToolCallingLoop] Autopilot: prior nudge produced no tool calls, stopping to avoid wasted requests');
			return undefined;
		}

		this.autopilotIterationCount++;
		return 'You stopped without calling task_complete. If work is left, continue from the last step. ' +
			'If the request is done, or was a question you have answered, call task_complete. ' +
			'If you are still blocked after trying a different approach, report the blocker and call task_complete. ' +
			'Do not repeat your last message.';
	}

	/**
	 * Advanced Autopilot continuation logic. Unlike standard Autopilot — where the model
	 * signals completion by calling `task_complete` — Advanced Autopilot relies solely on
	 * a small/fast goal classifier to judge whether the user's original request has been
	 * satisfied after each turn. `task_complete` is ignored as a stop signal: the loop
	 * continues until the classifier agrees the goal is met (or is impossible), or a safety
	 * cap on consecutive continuations is hit. Returns a continuation message or `undefined` to let the loop stop.
	 */
	private async advancedAutopilotContinue(result: IToolCallSingleResult, token: CancellationToken): Promise<string | undefined> {
		// Safety cap on consecutive classifier-driven continuations. Note run() resets
		// autopilotIterationCount whenever the model makes productive tool calls, so
		// this bounds stalled nudge loops rather than the total number of turns; the
		// overall run is still bounded by the global tool-call limit.
		if (this.autopilotIterationCount >= ToolCallingLoop.MAX_AUTOPILOT_ITERATIONS) {
			this._logService.info(`[ToolCallingLoop] Advanced Autopilot: hit max consecutive iterations (${ToolCallingLoop.MAX_AUTOPILOT_ITERATIONS}), letting it stop`);
			return undefined;
		}

		const classifierResult = await this._runAutopilotGoalClassifier(result, token);
		if (classifierResult?.done) {
			this._logService.info(`[ToolCallingLoop] Advanced Autopilot classifier: complete — ${classifierResult.reason}`);
			return undefined;
		}
		if (classifierResult?.impossible) {
			this._logService.info(`[ToolCallingLoop] Advanced Autopilot classifier: impossible — ${classifierResult.reason}`);
			return undefined;
		}
		if (classifierResult) {
			this.autopilotIterationCount++;
			this._logService.info(`[ToolCallingLoop] Advanced Autopilot classifier: incomplete — ${classifierResult.reason}`);
			this.autopilotLastUserReason = classifierResult.reason;
			return 'The Advanced Autopilot evaluator determined that your original request is not yet complete.\n\n' +
				`Reason: ${classifierResult.reason}\n\n` +
				'Pick up where you left off and keep working autonomously until the original request is fully satisfied. ' +
				'Do NOT repeat or restate your previous response.';
		}

		// Classifier unavailable (network/parse failure). Advanced Autopilot does not fall
		// back to task_complete, so issue one bounded generic nudge — unless a prior nudge
		// already stalled (no further tool calls), in which case stop to avoid wasted requests.
		if (this.autopilotStopHookActive && result.round.toolCalls.length === 0) {
			this._logService.info('[ToolCallingLoop] Advanced Autopilot: classifier unavailable and prior nudge produced no tool calls, stopping');
			return undefined;
		}
		this.autopilotIterationCount++;
		this._logService.warn('[ToolCallingLoop] Advanced Autopilot classifier returned no decision; falling back to a generic nudge');
		return 'Keep working autonomously until the original request is done. ' +
			'Continue from the last step and do not repeat your last message.';
	}

	/**
	 * Asks a small/fast model whether the user's original request has been fully
	 * satisfied by the conversation so far. Returns `undefined` if the classifier
	 * fails so callers can fall back to a rules-based decision.
	 *
	 * The classifier may also return `impossible: true` when the goal can never be
	 * satisfied in the current session (self-contradictory, missing capability,
	 * exhausted approaches). Callers treat that the same as `done: true` to bail
	 * out of the loop instead of nudging forever.
	 */
	private async _runAutopilotGoalClassifier(result: IToolCallSingleResult, token: CancellationToken): Promise<{ done: boolean; impossible?: boolean; reason: string } | undefined> {
		try {
			const endpoint = await this._endpointProvider.getChatEndpoint('copilot-utility-small');
			const originalRequest = (this.options.request.prompt ?? '').trim();
			const transcript = this._buildAutopilotTranscript(result);

			const systemPrompt = [
				'You are an evaluator inside an autonomous coding agent loop.',
				'You are judging whether the user-provided request has been fully satisfied by the conversation transcript below.',
				'',
				'Your response must be exactly one line in one of these forms, with no other text:',
				'- YES <quote evidence from the transcript that satisfies the request>',
				'- NO <quote what is missing or what still blocks the request>',
				'- IMPOSSIBLE <explain why the request can never be satisfied>',
				'',
				'Always include a reason, quoting specific text from the transcript whenever possible.',
				'If the transcript does not contain clear evidence that the request is satisfied, reply "NO insufficient evidence in transcript".',
				'',
				'Only use IMPOSSIBLE when the request is genuinely unachievable in this session — for example: the request is self-contradictory, depends on a resource or capability that is unavailable, or the assistant has explicitly tried and exhausted reasonable approaches and stated it cannot be done.',
				'The assistant claiming completion is evidence, not proof — independently verify by looking for concrete actions (tool calls, file edits, test runs) in the transcript. When in doubt, reply NO without IMPOSSIBLE.',
			].join('\n');

			const userPrompt = `Original user request:\n${originalRequest || '(empty)'}\n\nConversation transcript:\n${transcript}\n\nHas the original request been fully completed?`;

			const messages: Raw.ChatMessage[] = [
				{ role: Raw.ChatRole.System, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text: systemPrompt }] },
				{ role: Raw.ChatRole.User, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text: userPrompt }] },
			];

			const fetchResult = await endpoint.makeChatRequest(
				'autopilotGoalClassifier',
				messages,
				undefined,
				token,
				ChatLocation.Other,
				undefined,
				{ max_tokens: 500, temperature: 0 },
			);

			if (fetchResult.type !== ChatFetchResponseType.Success) {
				this._logService.warn(`[ToolCallingLoop] Autopilot goal classifier non-success response: ${fetchResult.type}`);
				return undefined;
			}

			const text = String(fetchResult.value ?? '').trim();
			const match = text.match(/^(YES|NO|IMPOSSIBLE)\b\s*[:.\-]?\s*([\s\S]*)$/i);
			if (!match) {
				this._logService.warn(`[ToolCallingLoop] Autopilot goal classifier unparseable response: ${text.slice(0, 200)}`);
				return undefined;
			}
			const verdict = match[1].toUpperCase();
			const done = verdict === 'YES';
			const impossible = verdict === 'IMPOSSIBLE';
			const reason = match[2].trim().replace(/\s+/g, ' ') ||
				(done ? 'Task complete' : impossible ? 'Task cannot be completed' : 'Task not yet complete');
			return { done, impossible, reason };
		} catch (e) {
			this._logService.warn(`[ToolCallingLoop] Autopilot goal classifier failed: ${e instanceof Error ? e.message : String(e)}`);
			return undefined;
		}
	}

	/**
	 * Renders the conversation so far (all previous tool-call rounds plus the current
	 * one) as a compact transcript for the goal classifier. Per-field truncation keeps
	 * a runaway file edit or grep result from blowing the small-model context window.
	 */
	private _buildAutopilotTranscript(result: IToolCallSingleResult): string {
		const MAX_ARGS_PER_CALL = 200;
		const MAX_RESPONSE_PER_TURN = 800;
		const MAX_TOTAL = 8000;

		const truncate = (s: string, max: number): string =>
			s.length <= max ? s : s.slice(0, max) + `… (truncated ${s.length - max} chars)`;

		const formatRound = (round: IToolCallRound, index: number): string => {
			const toolCalls = round.toolCalls.length === 0
				? '(none)'
				: round.toolCalls
					.map(tc => `${tc.name}(${truncate(tc.arguments ?? '', MAX_ARGS_PER_CALL)})`)
					.join('; ');
			const response = truncate((round.response ?? '').trim() || '(empty)', MAX_RESPONSE_PER_TURN);
			return `Turn ${index + 1}:\n  Tool calls: ${toolCalls}\n  Assistant response: ${response}`;
		};

		// Concatenate prior rounds plus the current round, then truncate the whole thing
		// from the front so we keep the most recent context if it overflows.
		const allRounds = [...this.toolCallRounds, result.round];
		const rendered = allRounds.map(formatRound).join('\n\n');
		if (rendered.length <= MAX_TOTAL) {
			return rendered;
		}
		return `… (earlier turns truncated)\n\n${rendered.slice(-MAX_TOTAL)}`;
	}

	/**
	 * Shows a progress spinner in the chat stream while autopilot continues.
	 * The spinner resolves to the past-tense message when {@link resolveAutopilotProgress} is called.
	 */
	private showAutopilotProgress(outputStream: ChatResponseStream | undefined, message: string, pastTenseMessage: string): void {
		this.resolveAutopilotProgress();
		const deferred = new DeferredPromise<void>();
		this.autopilotProgressDeferred = deferred;
		outputStream?.progress(message, async () => {
			await deferred.p;
			return pastTenseMessage;
		});
	}

	/**
	 * Resolves any pending autopilot progress spinner, transitioning it to its past-tense message.
	 */
	private resolveAutopilotProgress(): void {
		if (this.autopilotProgressDeferred) {
			this.autopilotProgressDeferred.complete(undefined);
			this.autopilotProgressDeferred = undefined;
		}
	}

	private isVoiceProgressEnabled(): boolean {
		return Boolean(this.options.enableVoiceProgress && this.options.request.isVoiceModeInput && !this.options.request.subAgentInvocationId);
	}

	protected reportVoiceProgress(outputStream: ChatResponseStream | undefined, phase: VoiceProgressPhase, summary?: string): boolean {
		if (!this.options.enableVoiceProgress || !this.options.request.isVoiceModeInput || this.options.request.subAgentInvocationId || this.reportedVoiceProgress.has(phase)) {
			return false;
		}
		this.reportedVoiceProgress.add(phase);
		outputStream?.voiceProgress(phase, summary ?? getVoiceProgressMessage(phase, this.options.request.id));
		this._logService.info(`[VoiceProgress] emitted request=${this.options.request.id} phase=${phase} source=${summary ? 'model' : 'fallback'} stream=${Boolean(outputStream)}`);
		return true;
	}

	protected getVoiceProgressFallbackPhase(round: IToolCallRound): VoiceProgressPhase | undefined {
		const hasEditingTool = round.toolCalls.some(call => isEditingTool(call.name));
		const validationFailed = round.toolCalls.some(call => getToolName(call.name) === ToolName.CoreTestFailure);
		if (validationFailed || (hasEditingTool && this.reportedVoiceProgress.has('validating'))) {
			return 'recovering';
		}
		if (!this.reportedVoiceProgress.has('editing') && hasEditingTool) {
			return 'editing';
		}
		if (round.toolCalls.some(isValidationToolCall)) {
			return 'validating';
		}
		if (round.toolCalls.some(call => isPlanningTool(call.name))) {
			return 'planning';
		}
		if (round.toolCalls.some(call => isInvestigatingTool(call.name))) {
			return 'investigating';
		}
		return undefined;
	}

	protected reportVoiceProgressForRound(outputStream: ChatResponseStream | undefined, round: IToolCallRound): void {
		const phase = this.getVoiceProgressFallbackPhase(round);
		if (!phase) {
			return;
		}
		const emitted = this.reportVoiceProgress(outputStream, phase);
		this._logService.info(`[VoiceProgress] fallback request=${this.options.request.id} phase=${phase} emitted=${emitted} tools=${round.toolCalls.map(call => getToolName(call.name)).join(',')}`);
	}

	protected ensureVoiceProgressTool(availableTools: LanguageModelToolInformation[]): LanguageModelToolInformation[] {
		if (!this.isVoiceProgressEnabled() || availableTools.some(tool => tool.name === ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME)) {
			return availableTools;
		}
		this._logService.info(`[VoiceProgress] injected tool request=${this.options.request.id} availableTools=${availableTools.length + 1}`);
		return [...availableTools, {
			name: ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME,
			description: 'Report one concise factual spoken progress update to the user at a meaningful stage change. Call this in parallel with actual work when possible. Do not use it for acknowledgements, questions, confirmations, or the final response.',
			inputSchema: {
				type: 'object',
				properties: {
					stage: {
						type: 'string',
						enum: ['investigating', 'planning', 'editing', 'validating', 'recovering'],
						description: 'The current work stage.',
					},
					summary: {
						type: 'string',
						minLength: 1,
						maxLength: voiceProgressSummaryMaxLength,
						description: 'A concise user-facing factual update in plain speech, without markdown, paths, commands, identifiers, secrets, reasoning, or raw source and tool output.',
					},
				},
				required: ['stage', 'summary'],
				additionalProperties: false,
			},
			tags: [],
			source: undefined,
		}];
	}

	/**
	 * Exposes `read_cached_output` on the model request while the coding-agent loop is on. Not without other tools:
	 * there is no output to read then, and a prompt without tool rounds makes the model call it again and again.
	 */
	protected ensureCachedOutputTool(availableTools: LanguageModelToolInformation[]): LanguageModelToolInformation[] {
		if (!useCopilotAgentLoop() || availableTools.length === 0 || availableTools.some(tool => tool.name === CACHED_OUTPUT_TOOL_NAME)) {
			return availableTools;
		}
		const tools: LanguageModelToolInformation[] = [...availableTools, {
			name: CACHED_OUTPUT_TOOL.name,
			description: CACHED_OUTPUT_TOOL.description,
			inputSchema: CACHED_OUTPUT_TOOL.inputSchema,
			tags: [],
			source: undefined,
		}];
		return this.codingAgentTools(tools);
	}

	private codingAgentTools(tools: LanguageModelToolInformation[]): LanguageModelToolInformation[] {
		const agent = tools.length > 0 && this.usesAgentMemory() ? this.codingAgentPolicies() : undefined;
		if (!agent) {
			return tools;
		}
		const mode = this.options.request.modeInstructions2;
		for (const ref of [...(this.options.request.toolReferences ?? []), ...(mode && !mode.isBuiltin ? mode.toolReferences ?? [] : [])]) {
			agent.keepTool(getToolName(ref.name));
		}
		return agent.toolsForRequest(tools).map(tool => 'tags' in tool ? tool : { ...tool, tags: [], source: undefined });
	}

	/** True for the main agent loop, which uses the working memory and the core tool set. */
	protected usesAgentMemory(): boolean {
		return false;
	}

	protected processVoiceProgressToolCalls(outputStream: ChatResponseStream | undefined, toolCalls: readonly IToolCall[]): void {
		if (!this.isVoiceProgressEnabled()) {
			return;
		}
		for (const toolCall of toolCalls) {
			if (toolCall.name !== ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME) {
				continue;
			}
			const parsed = parseVoiceProgressToolInput(toolCall.arguments);
			let resultMessage: string;
			if ('error' in parsed) {
				resultMessage = `Voice progress was not reported because ${parsed.error}.`;
			} else if (this.reportVoiceProgress(outputStream, parsed.input.stage, parsed.input.summary)) {
				resultMessage = 'Voice progress reported.';
			} else {
				resultMessage = `Voice progress for ${parsed.input.stage} was already reported.`;
			}
			this.toolCallResults[toolCall.id] = new LanguageModelToolResult2([new LanguageModelTextPart(resultMessage)]);
			this._logService.info(`[VoiceProgress] processed model tool request=${this.options.request.id} call=${toolCall.id} valid=${!('error' in parsed)}`);
		}
	}

	protected hasProductiveToolCalls(round: IToolCallRound): boolean {
		return round.toolCalls.some(toolCall =>
			toolCall.name !== ToolName.CoreTaskComplete
			&& toolCall.name !== ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME
		);
	}

	protected getPersistableToolCallingState(): { toolCallRounds: IToolCallRound[]; toolCallResults: Record<string, LanguageModelToolResult2> } {
		const toolCallRounds: IToolCallRound[] = [];
		const toolCallResults: Record<string, LanguageModelToolResult2> = {};
		for (const round of this.toolCallRounds) {
			const persistableRound = this.withoutVoiceProgressToolCalls(round);
			if (!persistableRound.toolCalls.length && !persistableRound.response && !persistableRound.thinking && !persistableRound.statefulMarker && !persistableRound.compaction && !persistableRound.hookContext) {
				continue;
			}
			toolCallRounds.push(persistableRound);
			for (const toolCall of persistableRound.toolCalls) {
				const result = this.toolCallResults[toolCall.id];
				if (result) {
					toolCallResults[toolCall.id] = result;
				}
			}
		}
		return { toolCallRounds, toolCallResults };
	}

	private withoutVoiceProgressToolCalls(round: IToolCallRound): IToolCallRound {
		const toolCalls = round.toolCalls.filter(toolCall => toolCall.name !== ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME);
		return toolCalls.length === round.toolCalls.length ? round : { ...round, toolCalls };
	}

	/**
	 * Ensures the `task_complete` tool is present in the available tools when running in
	 * autopilot mode. If it's missing (e.g. filtered out by the tool picker), it's resolved
	 * from the tools service and appended so the model can always signal completion.
	 */
	protected ensureAutopilotTools(availableTools: LanguageModelToolInformation[]): LanguageModelToolInformation[] {
		if (this.options.request.permissionLevel !== 'autopilot') {
			return availableTools;
		}
		if (availableTools.some(t => t.name === ToolName.CoreTaskComplete)) {
			return availableTools;
		}
		const taskCompleteTool = this._instantiationService.invokeFunction(
			accessor => accessor.get(IToolsService).getTool(ToolName.CoreTaskComplete)
		);
		if (taskCompleteTool) {
			this._logService.info('[ToolCallingLoop] Added task_complete tool for autopilot mode');
			return [...availableTools, taskCompleteTool];
		}
		this._logService.warn('[ToolCallingLoop] task_complete tool not found — autopilot completion may not work');
		return availableTools;
	}

	/**
	 * Whether the loop should auto-retry after a failed fetch in auto-approve/autopilot mode.
	 * Does not retry rate-limited, quota-exceeded, or cancellation errors.
	 */
	protected shouldAutoRetry(response: ChatResponse): boolean {
		const permLevel = this.options.request.permissionLevel;
		const autoMode = permLevel === 'autoApprove' || permLevel === 'autopilot';
		// With the Teenva policies on, the other modes retry a transient failure too (and say so in chat).
		if (!autoMode && !useCopilotAgentLoop()) {
			return false;
		}
		if (this.autopilotRetryCount >= ToolCallingLoop.MAX_AUTOPILOT_RETRIES) {
			return false;
		}
		if (isVisionAttachmentInaccessibleError(response)) {
			return false;
		}
		if (useCopilotAgentLoop() && isCodingAgentContextOverflow(response)) {
			return false;
		}
		if (!autoMode && !shouldRetryTransient({
			responseType: response.type,
			retryClass: codingAgentRetryClass(response),
			attempts: this.autopilotRetryCount,
			autoMode,
			policiesOn: useCopilotAgentLoop(),
			max: ToolCallingLoop.MAX_AUTOPILOT_RETRIES,
		})) {
			return false;
		}
		switch (response.type) {
			case ChatFetchResponseType.RateLimited: {
				// Honour Retry-After when the provider sent one (P0-C.9.F2).
				const retryAfter = (response as { retryAfter?: string | number }).retryAfter;
				return shouldRetryTransient({
					responseType: response.type,
					retryClass: codingAgentRetryClass(response),
					attempts: this.autopilotRetryCount,
					autoMode,
					policiesOn: useCopilotAgentLoop(),
					max: ToolCallingLoop.MAX_AUTOPILOT_RETRIES,
					retryAfter: retryAfter === undefined ? undefined : String(retryAfter),
				});
			}
			case ChatFetchResponseType.QuotaExceeded:
			case ChatFetchResponseType.Canceled:
			case ChatFetchResponseType.OffTopic:
			case ChatFetchResponseType.Refusal:
				return false;
			default:
				return response.type !== ChatFetchResponseType.Success;
		}
	}

	/**
	 * Called when a session starts to allow hooks to provide additional context.
	 * @param input The session start hook input containing source
	 * @param outputStream The output stream for displaying messages
	 * @param token Cancellation token
	 * @returns Result containing additional context from hooks
	 */
	protected async executeSessionStartHook(input: SessionStartHookInput, sessionId: string, outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<StartHookResult> {
		try {
			const results = await this._chatHookService.executeHook('SessionStart', this.options.request.hooks, input, sessionId, token);

			const additionalContexts: string[] = [];
			processHookResults({
				hookType: 'SessionStart',
				results,
				outputStream,
				logService: this._logService,
				onSuccess: (output) => {
					if (typeof output === 'object' && output !== null) {
						const hookOutput = output as SessionStartHookOutput;
						const additionalContext = hookOutput.hookSpecificOutput?.additionalContext;
						if (additionalContext) {
							additionalContexts.push(additionalContext);
							this._logService.trace(`[ToolCallingLoop] SessionStart hook provided context: ${additionalContext.substring(0, 100)}...`);
						}
					}
				},
				// SessionStart blocking errors and stopReason are silently ignored
				ignoreErrors: true,
			});

			return {
				additionalContext: additionalContexts.length > 0 ? additionalContexts.join('\n') : undefined
			};
		} catch (error) {
			if (isHookAbortError(error)) {
				throw error;
			}
			this._logService.error('[ToolCallingLoop] Error executing SessionStart hook', error);
			return {};
		}
	}

	/**
	 * Called when a subagent starts to allow hooks to provide additional context.
	 * @param input The subagent start hook input containing agent_id and agent_type
	 * @param outputStream The output stream for displaying messages
	 * @param token Cancellation token
	 * @returns Result containing additional context from hooks
	 */
	protected async executeSubagentStartHook(input: SubagentStartHookInput, sessionId: string, outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<SubagentStartHookResult> {
		try {
			const results = await this._chatHookService.executeHook('SubagentStart', this.options.request.hooks, input, sessionId, token);

			const additionalContexts: string[] = [];
			processHookResults({
				hookType: 'SubagentStart',
				results,
				outputStream,
				logService: this._logService,
				onSuccess: (output) => {
					if (typeof output === 'object' && output !== null) {
						const hookOutput = output as SubagentStartHookOutput;
						const additionalContext = hookOutput.hookSpecificOutput?.additionalContext;
						if (additionalContext) {
							additionalContexts.push(additionalContext);
							this._logService.trace(`[ToolCallingLoop] SubagentStart hook provided context: ${additionalContext.substring(0, 100)}...`);
						}
					}
				},
				// SubagentStart blocking errors and stopReason are silently ignored
				ignoreErrors: true,
			});

			return {
				additionalContext: additionalContexts.length > 0 ? additionalContexts.join('\n') : undefined
			};
		} catch (error) {
			if (isHookAbortError(error)) {
				throw error;
			}
			this._logService.error('[ToolCallingLoop] Error executing SubagentStart hook', error);
			return {};
		}
	}

	/**
	 * Called before a subagent stops to give hooks a chance to block the stop.
	 * @param input The subagent stop hook input containing agent_id, agent_type, and stop_hook_active flag
	 * @param outputStream The output stream for displaying messages
	 * @param token Cancellation token
	 * @returns Result indicating whether to continue and the reasons
	 */
	protected async executeSubagentStopHook(input: SubagentStopHookInput, sessionId: string, outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<SubagentStopHookResult> {
		try {
			const results = await this._chatHookService.executeHook('SubagentStop', this.options.request.hooks, input, sessionId, token);

			const blockingReasons = new Set<string>();
			processHookResults({
				hookType: 'SubagentStop',
				results,
				outputStream,
				logService: this._logService,
				onSuccess: (output) => {
					if (typeof output === 'object' && output !== null) {
						const hookOutput = output as SubagentStopHookOutput;
						const specific = hookOutput.hookSpecificOutput;
						this._logService.trace(`[ToolCallingLoop] Checking SubagentStop hook output: decision=${specific?.decision}, reason=${specific?.reason}`);
						if (specific?.decision === 'block' && specific.reason) {
							this._logService.trace(`[ToolCallingLoop] SubagentStop hook blocked: ${specific.reason}`);
							blockingReasons.add(specific.reason);
						}
					}
				},
				// Collect errors as blocking reasons (stderr from exit code != 0)
				onError: (errorMessage) => {
					if (errorMessage) {
						this._logService.trace(`[ToolCallingLoop] SubagentStop hook error collected as blocking reason: ${errorMessage}`);
						blockingReasons.add(errorMessage);
					}
				},
			});

			if (blockingReasons.size > 0) {
				return { shouldContinue: true, reasons: [...blockingReasons] };
			}
			return { shouldContinue: false };
		} catch (error) {
			if (isHookAbortError(error)) {
				throw error;
			}
			this._logService.error('[ToolCallingLoop] Error executing SubagentStop hook', error);
			return { shouldContinue: false };
		}
	}

	/**
	 * Shows a message when the subagent stop hook blocks the subagent from stopping.
	 * Override in subclasses to customize the display.
	 * @param outputStream The output stream for displaying messages
	 * @param reasons The reasons the subagent stop hook blocked stopping
	 */
	protected showSubagentStopHookBlockedMessage(outputStream: ChatResponseStream | undefined, reasons: readonly string[]): void {
		if (outputStream) {
			if (reasons.length === 1) {
				outputStream.hookProgress('SubagentStop', reasons[0]);
			} else {
				const formattedReasons = reasons.map((r, i) => `${i + 1}. ${r}`).join('\n');
				outputStream.hookProgress('SubagentStop', formattedReasons);
			}
		}
		this._logService.trace(`[ToolCallingLoop] SubagentStop hook blocked stopping: ${reasons.join('; ')}`);
	}

	private throwIfCancelled(token: CancellationToken) {
		if (token.isCancellationRequested) {
			this.turn.setResponse(TurnStatus.Cancelled, undefined, undefined, CanceledResult);
			throw new CancellationError();
		}
	}

	/**
	 * Executes start hooks (SessionStart for regular sessions, SubagentStart for subagents).
	 * Should be called before run() to allow hooks to provide context before the first prompt.
	 *
	 * - For subagents: Always executes SubagentStart hook
	 * - For regular sessions: Only executes SessionStart hook on the first turn
	 * @throws HookAbortError if a hook requests the session/subagent to abort
	 */
	public async runStartHooks(outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<void> {
		const sessionId = this.options.conversation.sessionId;
		const hasHooks = this.options.request.hasHooksEnabled;

		// Report which hooks are configured for this request
		this._chatHookService.logConfiguredHooks(this.options.request.hooks);

		// Execute SubagentStart hook for subagent requests, or SessionStart hook for first turn of regular sessions
		if (this.options.request.subAgentInvocationId) {
			const startHookResult = await this.executeSubagentStartHook({
				agent_id: this.options.request.subAgentInvocationId,
				agent_type: this.options.request.subAgentName ?? 'default',
			}, sessionId, outputStream, token);
			if (startHookResult.additionalContext) {
				this.additionalHookContext = startHookResult.additionalContext;
				this._logService.info(`[ToolCallingLoop] SubagentStart hook provided context for subagent ${this.options.request.subAgentInvocationId}`);
			}
		} else {
			const isFirstTurn = this.options.conversation.turns.length === 1;

			if (hasHooks) {
				// Build history from prior turns (excluding the current one) for transcript replay
				const priorTurns = this.options.conversation.turns.slice(0, -1);
				const history: IHistoricalTurn[] = priorTurns.map(turn => ({
					userMessage: turn.request.message,
					timestamp: turn.startTime,
					rounds: turn.rounds.map(round => ({
						response: round.response,
						toolCalls: round.toolCalls.map(tc => ({
							name: tc.name,
							arguments: tc.arguments,
							id: tc.id,
						})),
						reasoningText: round.thinking
							? (Array.isArray(round.thinking.text) ? round.thinking.text.join('') : round.thinking.text)
							: undefined,
						timestamp: round.timestamp,
					})),
				}));

				// Start the transcript (will replay history if no file exists yet)
				await this._sessionTranscriptService.startSession(sessionId, undefined, history.length > 0 ? history : undefined);
			}

			if (isFirstTurn) {
				const startHookResult = await this.executeSessionStartHook({
					source: 'new',
					model: this.options.request.model?.id ?? 'unknown',
					agent_type: this.agentName,
				}, sessionId, outputStream, token);
				if (startHookResult.additionalContext) {
					this.additionalHookContext = startHookResult.additionalContext;
					this._logService.info('[ToolCallingLoop] SessionStart hook provided context for session');
				}
			}
		}

		// Log the user message for the transcript. Without a session it is kept until the session starts.
		if (!this.options.request.subAgentInvocationId || this._sessionTranscriptService.getTranscriptPath(sessionId)) {
			this._sessionTranscriptService.logUserMessage(
				sessionId,
				this.turn.request.message,
			);
		}
	}

	public async run(outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<IToolCallLoopResult> {
		const agentName = this.agentName ?? 'Teenva AI Chat';

		// Extract custom mode name for debug logging (kept separate from agentName to avoid metric cardinality)
		const modeInstructions = (this.options.request as { modeInstructions2?: { name?: string; isBuiltin?: boolean } }).modeInstructions2;
		const customModeName = modeInstructions?.name && !modeInstructions.isBuiltin ? modeInstructions.name : undefined;
		const agentType: 'builtin' | 'custom' = modeInstructions && modeInstructions.isBuiltin === false ? 'custom' : 'builtin';

		// If this is a subagent request, look up the parent trace context stored by the parent agent's execute_tool span
		// Try subAgentInvocationId first (unique per subagent, supports parallel), then request-level key
		const subAgentInvocationId = this.options.request.subAgentInvocationId;
		const parentRequestId = this.options.request.parentRequestId;
		const parentTraceContext = (subAgentInvocationId
			? this._otelService.getStoredTraceContext(`subagent:invocation:${subAgentInvocationId}`)
			: undefined)
			?? (() => {
				// For request-level fallback, read and re-store so parallel subagents can all read it
				if (!parentRequestId) { return undefined; }
				const ctx = this._otelService.getStoredTraceContext(`subagent:request:${parentRequestId}`);
				if (ctx) { this._otelService.storeTraceContext(`subagent:request:${parentRequestId}`, ctx); }
				return ctx;
			})();

		// Get the VS Code chat session ID from the CapturingToken (same mechanism as old debug panel)
		const chatSessionId = getCurrentCapturingToken()?.chatSessionId;
		const parentChatSessionId = getCurrentCapturingToken()?.parentChatSessionId;
		const debugLogLabel = getCurrentCapturingToken()?.debugLogLabel;

		return this._otelService.startActiveSpan(
			`invoke_agent ${agentName}`,
			{
				kind: SpanKind.INTERNAL,
				attributes: {
					[GenAiAttr.OPERATION_NAME]: GenAiOperationName.INVOKE_AGENT,
					...agentIdentityAttributes(this._otelService.config, this._authenticationService),
					[GenAiAttr.PROVIDER_NAME]: GenAiProviderName.GITHUB,
					[GenAiAttr.AGENT_NAME]: agentName,
					[GenAiAttr.CONVERSATION_ID]: this.options.conversation.sessionId,
					[CopilotChatAttr.SESSION_ID]: this.options.conversation.sessionId,
					...(chatSessionId ? { [CopilotChatAttr.CHAT_SESSION_ID]: chatSessionId } : {}),
					...(parentChatSessionId ? { [CopilotChatAttr.PARENT_CHAT_SESSION_ID]: parentChatSessionId } : {}),
					...(debugLogLabel ? { [CopilotChatAttr.DEBUG_LOG_LABEL]: debugLogLabel } : {}),
					...(customModeName ? { [CopilotChatAttr.MODE_NAME]: customModeName } : {}),
					[GitHubCopilotAttr.AGENT_TYPE]: agentType,
					...workspaceMetadataToOTelAttributes(resolveWorkspaceOTelMetadata(this._gitService)),
				},
				parentTraceContext,
			},
			async (span) => {
				const otelStartTime = Date.now();

				// Register this session as a child of its parent so that debug
				// log entries are routed to a dedicated child JSONL file.
				// parentChatSessionId is only set on subagent requests
				// (see CapturingToken setup in defaultIntentRequestHandler).
				if (chatSessionId) {
					const fileLogger = this._instantiationService.invokeFunction(accessor =>
						accessor.get(IChatDebugFileLoggerService));

					// Register this session as a child of its parent so that debug
					// log entries are routed to a dedicated child JSONL file.
					// parentChatSessionId is only set on subagent requests
					// (see CapturingToken setup in defaultIntentRequestHandler).
					if (parentChatSessionId) {
						const childLabel = debugLogLabel ?? `runSubagent-${agentName}`;
						fileLogger.startChildSession(
							chatSessionId, parentChatSessionId, childLabel, parentTraceContext?.spanId);
						// Also register the invoke_agent span's ID so that hook spans
						// (whose parentSpanId is this span) are routed to the child session.
						const invokeSpanId = span.getSpanContext()?.spanId;
						if (invokeSpanId) {
							fileLogger.registerSpanSession(invokeSpanId, chatSessionId);
						}
					} else {
						// For top-level agent invocations (not subagents), start a debug
						// file logging session so entries are flushed to JSONL on disk.
						// This is idempotent — calling startSession on an already-started
						// session just promotes it if needed.
						fileLogger.startSession(chatSessionId).catch(() => { /* best effort */ });
					}
				}

				// Resolve the endpoint once for session start + request model attribute.
				let requestModel: string | undefined;
				try {
					const endpoint = await this._endpointProvider.getChatEndpoint(this.options.request);
					requestModel = endpoint.model;
					span.setAttribute(GenAiAttr.REQUEST_MODEL, endpoint.model);
				} catch { /* endpoint not yet available */ }

				// Emit session start event and metric for top-level agent invocations (not subagents)
				if (!parentTraceContext) {
					GenAiMetrics.incrementSessionCount(this._otelService);
					emitSessionStartEvent(this._otelService, this.options.conversation.sessionId, requestModel ?? 'unknown', agentName);
				}

				// Always capture user input message for the debug panel
				{
					const userMessage = this.turn.request.message;
					const maxLen = this._otelService.config.maxAttributeSizeChars;
					span.setAttribute(GenAiAttr.INPUT_MESSAGES, truncateForOTel(JSON.stringify([
						{ role: 'user', parts: [{ type: 'text', content: userMessage }] }
					]), maxLen));
					// Set USER_REQUEST so event translator can emit user.message
					if (userMessage) {
						span.setAttribute(CopilotChatAttr.USER_REQUEST, truncateForOTel(userMessage, maxLen));
					}
					// Emit user_message span event for real-time debug panel streaming
					if (userMessage) {
						span.addEvent('user_message', { content: truncateForOTel(userMessage, maxLen), ...(chatSessionId ? { [CopilotChatAttr.CHAT_SESSION_ID]: chatSessionId } : {}) });
					}
				}

				// Accumulate token usage across all LLM turns per GenAI agent span spec
				let totalInputTokens = 0;
				let totalOutputTokens = 0;
				let totalCacheReadTokens = 0;
				let totalCacheCreationTokens = 0;
				let totalReasoningTokens = 0;
				let lastResolvedModel: string | undefined;
				let turnIndex = 0;
				const tokenListener = this.onDidReceiveResponse(({ response }) => {
					const turnInputTokens = response.type === ChatFetchResponseType.Success ? (response.usage?.prompt_tokens || 0) : 0;
					const turnOutputTokens = response.type === ChatFetchResponseType.Success ? (response.usage?.completion_tokens || 0) : 0;
					if (response.type === ChatFetchResponseType.Success && response.usage) {
						totalInputTokens += turnInputTokens;
						totalOutputTokens += turnOutputTokens;
						totalCacheReadTokens += (response.usage.prompt_tokens_details?.cached_tokens || 0);
						totalCacheCreationTokens += (response.usage.prompt_tokens_details?.cache_creation_input_tokens || 0);
						totalReasoningTokens += (response.usage.completion_tokens_details?.reasoning_tokens || 0);
					}
					if (response.type === ChatFetchResponseType.Success && response.resolvedModel) {
						lastResolvedModel = response.resolvedModel;
					}
					emitAgentTurnEvent(this._otelService, turnIndex, turnInputTokens, turnOutputTokens, 0);
					turnIndex++;
				});

				try {
					const result = await this._runLoop(outputStream, token, span, chatSessionId);
					span.setAttributes({
						[CopilotChatAttr.TURN_COUNT]: result.toolCallRounds.length,
						[GenAiAttr.USAGE_INPUT_TOKENS]: totalInputTokens,
						[GenAiAttr.USAGE_OUTPUT_TOKENS]: totalOutputTokens,
						...(totalCacheReadTokens ? { [GenAiAttr.USAGE_CACHE_READ_INPUT_TOKENS]: totalCacheReadTokens } : {}),
						...(totalCacheCreationTokens ? { [GenAiAttr.USAGE_CACHE_CREATION_INPUT_TOKENS]: totalCacheCreationTokens } : {}),
						// Reasoning tokens are a SUBSET of USAGE_OUTPUT_TOKENS (mirrors OpenAI
						// completion_tokens_details.reasoning_tokens), so this is a sub-breakdown
						// of output, not an addition.
						...(totalReasoningTokens ? { [GenAiAttr.USAGE_REASONING_OUTPUT_TOKENS]: totalReasoningTokens } : {}),
						...(lastResolvedModel ? { [GenAiAttr.RESPONSE_MODEL]: normalizeResponseModel(requestModel, lastResolvedModel) ?? lastResolvedModel } : {}),
					});
					// Always capture agent output message and tool definitions for the debug panel
					{
						const lastRound = result.toolCallRounds.at(-1);
						if (lastRound?.response) {
							const responseText = Array.isArray(lastRound.response) ? lastRound.response.join('') : lastRound.response;
							span.setAttribute(GenAiAttr.OUTPUT_MESSAGES, truncateForOTel(JSON.stringify([
								{ role: 'assistant', parts: [{ type: 'text', content: responseText }] }
							])));
						}
						// Log tool definitions once on the agent span (same set across all turns).
						// Includes `parameters` (inputSchema) per OTel GenAI semantic convention so
						// trace viewers can render full tool signatures (issue #300318).
						if (result.availableTools.length > 0) {
							const toolDefsJson = stringifyToolDefinitionsForOTel(result.availableTools);
							if (toolDefsJson) {
								span.setAttribute(GenAiAttr.TOOL_DEFINITIONS, truncateForOTel(toolDefsJson));
							}
						}
					}
					span.setStatus(SpanStatusCode.OK);

					// Record agent-level metrics
					const durationSec = (Date.now() - otelStartTime) / 1000;
					GenAiMetrics.recordAgentDuration(this._otelService, agentName, durationSec);
					GenAiMetrics.recordAgentTurnCount(this._otelService, agentName, result.toolCallRounds.length);

					return result;
				} catch (err) {
					span.setStatus(SpanStatusCode.ERROR, err instanceof Error ? err.message : String(err));
					span.setAttribute(StdAttr.ERROR_TYPE, err instanceof Error ? err.constructor.name : 'Error');
					throw err;
				} finally {
					tokenListener.dispose();
				}
			},
		);
	}

	private async _runLoop(outputStream: ChatResponseStream | undefined, token: CancellationToken, agentSpan?: ISpanHandle, chatSessionId?: string): Promise<IToolCallLoopResult> {
		let i = 0;
		let lastResult: IToolCallSingleResult | undefined;
		let lastRequestMessagesStartingIndexForRun: number | undefined;
		let stopHookActive = false;
		const sessionId = this.options.conversation.sessionId;

		// Store span context so runOne() can emit tools_available on first call
		this.agentSpan = agentSpan;
		this.chatSessionIdForTools = chatSessionId;
		this.toolsAvailableEmitted = false;
		this.reportedVoiceProgress.clear();
		this._logService.info(`[VoiceProgress] loop request=${this.options.request.id} configured=${Boolean(this.options.enableVoiceProgress)} voice=${Boolean(this.options.request.isVoiceModeInput)} subagent=${Boolean(this.options.request.subAgentInvocationId)} stream=${Boolean(outputStream)}`);

		try {
		while (true) {
			if (lastResult && i++ >= this.options.toolCallLimit) {
				// In Autopilot mode, silently increase the limit and continue
				// without showing the confirmation dialog, up to a hard cap.
				const permLevel = this.options.request.permissionLevel;
				if (permLevel === 'autopilot' && this.options.toolCallLimit < 200) {
					this.options.toolCallLimit = Math.min(Math.round(this.options.toolCallLimit * 3 / 2), 200);
					this.showAutopilotProgress(outputStream, l10n.t('Autopilot: extending tool call limit\u2026'), l10n.t('Autopilot extended tool call limit'));
				} else {
					lastResult = this.hitToolCallLimit(outputStream, lastResult);
					await this.commitCodingAgentMetrics('max_turns');
					break;
				}
			}

			// Check if VS Code has requested we gracefully yield before starting the next iteration.
			// In autopilot mode, don't yield until the task is actually complete.
			if (lastResult && this.options.yieldRequested?.()) {
				if (this.options.request.permissionLevel !== 'autopilot' || this.taskCompleted) {
					await this.commitCodingAgentMetrics('model_stop');
					break;
				}
			}

			try {
				const turnId = String(i);
				this._sessionTranscriptService.logAssistantTurnStart(sessionId, turnId);
				agentSpan?.addEvent('turn_start', { turnId, ...(chatSessionId ? { [CopilotChatAttr.CHAT_SESSION_ID]: chatSessionId } : {}) });
				this.resolveAutopilotProgress();
				const result = await this.runOne(outputStream, i, token);
				this.reportVoiceProgressForRound(outputStream, result.round);
				if (lastRequestMessagesStartingIndexForRun === undefined) {
					lastRequestMessagesStartingIndexForRun = result.lastRequestMessages.length - 1;
				}
				lastResult = {
					...result,
					hadIgnoredFiles: lastResult?.hadIgnoredFiles || result.hadIgnoredFiles
				};

				if (this.codingAgentCleanStop) {
					if (!this.codingAgentPendingMetrics) {
						this.queueCodingAgentMetrics(result);
					}
					await this.commitCodingAgentMetrics('model_stop', 'none');
					break;
				}

				if (this.codingAgentHardStop) {
					if (!this.codingAgentPendingMetrics) {
						this.queueCodingAgentMetrics(result);
					}
					await this.commitCodingAgentMetrics(this.codingAgentStopReason ?? 'error', 'none');
				} else {
					await this.commitCodingAgentMetrics('continue');
					this.queueCodingAgentMetrics(result);
				}
				this.toolCallRounds.push(result.round);
				this._sessionTranscriptService.logAssistantTurnEnd(sessionId, turnId);
				agentSpan?.addEvent('turn_end', { turnId, ...(chatSessionId ? { [CopilotChatAttr.CHAT_SESSION_ID]: chatSessionId } : {}) });

				// If the model produced productive (non-task_complete) tool calls after being nudged,
				// reset the stop hook flag and iteration count so it can be nudged again.
				if (this.autopilotStopHookActive && this.hasProductiveToolCalls(result.round)) {
					this.autopilotStopHookActive = false;
					this.autopilotIterationCount = 0;
				}

				if (!result.round.toolCalls.length || result.response.type !== ChatFetchResponseType.Success) {
					// If cancelled, don't run stop hooks - just break immediately
					if (token.isCancellationRequested) {
						await this.commitCodingAgentMetrics('aborted', 'none');
						break;
					}

					if (this.codingAgentCleanStop || this.codingAgentHardStop) {
						break;
					}

					if (useCopilotAgentLoop() && result.response.type === ChatFetchResponseType.Length) {
						if (this.codingAgentOutputLimitNudges >= ToolCallingLoop.maxCodingAgentOutputLimitNudges) {
							await this.commitCodingAgentMetrics('output_limit', 'output_limit');
							break;
						}
						this.codingAgentOutputLimitNudges++;
						this.codingAgentNudge = OUTPUT_LIMIT_NUDGE;
						this.noteCodingAgentRetry('output_limit');
						continue;
					}

					// In auto-approve modes, auto-retry on transient errors (not rate-limited or quota-exceeded)
					if (result.response.type !== ChatFetchResponseType.Success && this.shouldAutoRetry(result.response)) {
						this.noteCodingAgentRetry(codingAgentRetryClass(result.response));
						this.autopilotRetryCount++;
						if (useCopilotAgentLoop()) {
							this.codingAgentNudge = brokenReplyNudge(result.response);
						}
						this._logService.info(`[ToolCallingLoop] Auto-retrying on error (attempt ${this.autopilotRetryCount}/${ToolCallingLoop.MAX_AUTOPILOT_RETRIES}): ${result.response.type}`);
						this.reportVoiceProgress(outputStream, 'recovering');
						const retryMode = this.options.request.permissionLevel;
						if (retryMode === 'autopilot') {
							this.showAutopilotProgress(outputStream, l10n.t('Autopilot: recovering from a request error\u2026'), l10n.t('Autopilot recovered from a request error'));
						} else if (retryMode === 'autoApprove') {
							this.showAutopilotProgress(outputStream, l10n.t('Recovering from a request error\u2026'), l10n.t('Recovered from a request error'));
						} else {
							this.showAutopilotProgress(
								outputStream,
								retryNotice(this.autopilotRetryCount, ToolCallingLoop.MAX_AUTOPILOT_RETRIES, fallbackModelFor(this.autopilotRetryCount, teenvaFallbackModel())),
								l10n.t('The model request was retried'),
							);
						}
						await timeout(retryDelayMs(this.autopilotRetryCount, (result.response as { retryAfter?: string }).retryAfter), token);
						continue;
					}

					// The model is about to stop. If it changed code and no check passed since, ask it to check first.
					if (useCopilotAgentLoop() && result.response.type === ChatFetchResponseType.Success && !this.options.request.subAgentInvocationId) {
						const verify = await this.codingAgentPolicies()?.verificationNudge(result.availableTools.map(tool => tool.name), this.turn.request.message, this.toolCallRounds.map(round => round.response).filter(text => text.trim().length > 0));
						if (verify) {
							this._logService.info('[ToolCallingLoop] Verify nudge: the model stopped after an edit with no passing check');
							this.codingAgentNudge = withFinalAnswer(verify);
							this.noteCodingAgentRetry('verify_nudge');
							continue;
						}
					}

					// Empty stop after tools/thinking: nudge once so the user gets a real answer
					// instead of a truncated "I'll look at…" thread with no summary.
					if (
						result.response.type === ChatFetchResponseType.Success &&
						!this.options.request.subAgentInvocationId &&
						isEmptyAgentTurn(result.round.toolCalls.length, result.round.response) &&
						this.codingAgentEmptyNudges < ToolCallingLoop.maxCodingAgentEmptyNudges
					) {
						this.codingAgentEmptyNudges++;
						this._logService.info('[ToolCallingLoop] Empty turn: model stopped with no text and no tool calls; nudging once');
						this.codingAgentNudge = EMPTY_TURN_NUDGE;
						this.noteCodingAgentRetry('empty_nudge');
						continue;
					}

					// Autopilot runs these checks in `task_complete`. Agent mode does not have that tool, so they run here.
					if (
						useCopilotAgentLoop() &&
						result.response.type === ChatFetchResponseType.Success &&
						!this.options.request.subAgentInvocationId &&
						this.options.request.permissionLevel !== 'autopilot'
					) {
						const finish = await this.codingAgentPolicies()?.finishNudge({
							prompt: this.turn.request.message,
							requestId: this.turn.id,
							assistantTexts: this.toolCallRounds.map(round => round.response).filter(text => text.trim().length > 0),
							toolCalls: this.toolCallRounds.flatMap(round => round.toolCalls),
							askReviewer: (system, prompt, tools) => this.askCodingAgentReviewer(system, prompt, tools, outputStream, token),
							isIgnored: file => this._instantiationService.invokeFunction(accessor => accessor.get(IIgnoreService)).isCopilotIgnored(URI.file(file), token),
						});
						if (finish && !token.isCancellationRequested) {
							this._logService.info('[ToolCallingLoop] Finish nudge: the model stopped with something left to do');
							this.codingAgentNudge = withFinalAnswer(finish);
							this.noteCodingAgentRetry('finish_nudge');
							continue;
						}
					}

					// Before stopping, execute the stop hook
					if (this.options.request.subAgentInvocationId) {
						const stopHookResult = await this.executeSubagentStopHook({
							agent_id: this.options.request.subAgentInvocationId,
							agent_type: this.options.request.subAgentName ?? 'default',
							stop_hook_active: stopHookActive,
						}, sessionId, outputStream, token);
						const joinedReasons = stopHookResult.reasons?.join('; ');
						this._logService.info(`[ToolCallingLoop] Subagent stop hook result: shouldContinue=${stopHookResult.shouldContinue}, reasons=${joinedReasons}`);
						if (stopHookResult.shouldContinue && stopHookResult.reasons?.length) {
							// The stop hook blocked stopping - show reasons and continue
							this.showSubagentStopHookBlockedMessage(outputStream, stopHookResult.reasons);
							// Store the joined reasons so it can be passed to the model in the next prompt
							this.stopHookReason = joinedReasons;
							// Also persist on the round so it survives across turns
							result.round.hookContext = formatHookContext(stopHookResult.reasons);
							this._logService.info(`[ToolCallingLoop] Subagent stop hook blocked, continuing with reasons: ${joinedReasons}`);
							stopHookActive = true;
							continue;
						}
					} else {
						const stopHookResult = await this.executeStopHook({ stop_hook_active: stopHookActive }, sessionId, outputStream, token);
						const joinedReasons = stopHookResult.reasons?.join('; ');
						this._logService.info(`[ToolCallingLoop] Stop hook result: shouldContinue=${stopHookResult.shouldContinue}, reasons=${joinedReasons}`);
						if (stopHookResult.shouldContinue && stopHookResult.reasons?.length) {
							// The stop hook blocked stopping - show reasons and continue
							this.showStopHookBlockedMessage(outputStream, stopHookResult.reasons);
							// Store the joined reasons so it can be passed to the model in the next prompt
							this.stopHookReason = joinedReasons;
							// Also persist on the round so it survives across turns
							result.round.hookContext = formatHookContext(stopHookResult.reasons);
							this._logService.info(`[ToolCallingLoop] Stop hook blocked, continuing with reasons: ${joinedReasons}`);
							stopHookActive = true;
							this.stopHookUserInitiated = true;
							continue;
						}
					}

					// In Autopilot mode, check if the task is actually done before stopping.
					// This acts as an internal stop hook that keeps the agent churning until completion.
					if (this.options.request.permissionLevel === 'autopilot' && result.response.type === ChatFetchResponseType.Success) {
						const autopilotContinue = await this.shouldAutopilotContinue(result, token);
						if (autopilotContinue) {
							this._logService.info(`[ToolCallingLoop] Autopilot internal stop hook: continuing because task may not be complete`);
							const userReason = this.autopilotLastUserReason;
							const spinnerMessage = userReason
								? l10n.t('Autopilot: continuing — {0}', userReason)
								: l10n.t('Autopilot: verifying task is done\u2026');
							const spinnerPastTense = userReason
								? l10n.t('Autopilot continued: {0}', userReason)
								: l10n.t('Autopilot continued working');
							this.showAutopilotProgress(outputStream, spinnerMessage, spinnerPastTense);
							this.stopHookReason = autopilotContinue;
							result.round.hookContext = formatHookContext([autopilotContinue]);
							this.autopilotStopHookActive = true;
							continue;
						}
					}

					if (result.response.type === ChatFetchResponseType.Success) {
						await this.commitCodingAgentMetrics('model_stop', 'none');
					} else if (result.response.type === ChatFetchResponseType.Canceled) {
						await this.commitCodingAgentMetrics('aborted', 'none');
					} else {
						await this.commitCodingAgentMetrics('error', codingAgentRetryClass(result.response));
					}
					break;
				}
			} catch (e) {
				if (isCancellationError(e)) {
					await this.commitCodingAgentMetrics('aborted', 'none');
					if (lastResult) {
						break;
					}
					throw e;
				}

				this.codingAgentTurnFailed = true;
				await this.commitCodingAgentMetrics('error', 'retryable');
				throw e;
			}
		}

		this.resolveAutopilotProgress();

		this.emitReadFileTrajectories().catch(err => {
			this._logService.error('Error emitting read file trajectories', err);
		});

		const toolCallRoundsToDisplay = lastResult.lastRequestMessages.slice(lastRequestMessagesStartingIndexForRun ?? 0).filter((m): m is Raw.ToolChatMessage => m.role === Raw.ChatRole.Tool);
		for (const toolRound of toolCallRoundsToDisplay) {
			const result = this.toolCallResults[toolRound.toolCallId];
			if (result instanceof LanguageModelToolResult2) {
				for (const part of result.content) {
					if (part instanceof LanguageModelDataPart2 && part.mimeType === 'application/pull-request+json' && part.audience?.includes(LanguageModelPartAudience.User)) {
						const data: { uri: string; title: string; description: string; author: string; linkTag: string } = JSON.parse(part.data.toString());
						outputStream?.push(new ChatResponsePullRequestPart({ command: 'teenva.agent.chat.openPullRequestReroute', title: l10n.t('View Pull Request {0}', data.linkTag), arguments: [Number(data.linkTag.substring(1))] }, data.title, data.description, data.author, data.linkTag));
					}
				}
			}
		}
		const persistableState = this.getPersistableToolCallingState();
		return {
			...lastResult,
			round: this.withoutVoiceProgressToolCalls(lastResult.round),
			...persistableState,
		};
		} finally {
			if (this.codingAgentPendingMetrics) {
				await this.commitCodingAgentMetrics(token.isCancellationRequested ? 'aborted' : 'error');
			}
			await this.finishCodingAgentTurn(lastResult, token, this.codingAgentTurnFailed);
		}
	}

	private async emitReadFileTrajectories() {
		// We are tuning our `read_file` tool to read files more effectively and efficiently.
		// This is a likely-temporary function that emits trajectory telemetry read_files
		// at the end of each agentic loop so that we can do so, in addition to the
		// per-call telemetry in ReadFileTool

		function tryGetRFArgs(call: IToolCall): ReadFileParams | undefined {
			if (call.name !== ToolName.ReadFile) {
				return undefined;
			}
			try {
				return JSON.parse(call.arguments);
			} catch {
				return undefined;
			}
		}

		const consumed = new Set<string>();
		const tcrs = this.toolCallRounds;
		for (let i = 0; i < tcrs.length; i++) {
			const { toolCalls } = tcrs[i];
			for (const call of toolCalls) {
				if (consumed.has(call.id)) {
					continue;
				}
				const args = tryGetRFArgs(call);
				if (!args) {
					continue;
				}

				const seqArgs = [args];
				consumed.add(call.id);

				for (let k = i + 1; k < tcrs.length; k++) {
					for (const call2 of tcrs[k].toolCalls) {
						if (consumed.has(call2.id)) {
							continue;
						}

						const args2 = tryGetRFArgs(call2);
						if (!args2 || args2.filePath !== args.filePath) {
							continue;
						}

						consumed.add(call2.id);
						seqArgs.push(args2);
					}
				}

				let chunkSizeTotal = 0;
				let chunkSizeNo = 0;
				for (const arg of seqArgs) {
					if ('startLine' in arg) {
						chunkSizeNo++;
						chunkSizeTotal += arg.endLine - arg.startLine + 1;
					} else if (arg.limit) {
						chunkSizeNo++;
						chunkSizeTotal += arg.limit;
					}
				}

				/* __GDPR__
					"readFileTrajectory" : {
						"owner": "connor4312",
						"comment": "read_file tool invokation trajectory",
						"model": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "The model that invoked the tool" },
						"rounds": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "The number of times the file was read sequentially" },
						"avgChunkSize": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "The number of lines read at a time" }
					}
				*/
				this._telemetryService.sendMSFTTelemetryEvent('readFileTrajectory',
					{
						// model will be undefined in the simulator
						model: this.options.request.model?.id,
					},
					{
						rounds: seqArgs.length,
						avgChunkSize: chunkSizeNo > 0 ? Math.round(chunkSizeTotal / chunkSizeNo) : -1,
					}
				);
			}
		}
	}

	private hitToolCallLimit(stream: ChatResponseStream | undefined, lastResult: IToolCallSingleResult) {
		if (stream && this.options.onHitToolCallLimit === ToolCallLimitBehavior.Confirm) {
			const messageString = new MarkdownString(l10n.t({
				message: 'Teenva AI has been working on this problem for a while. It can continue to iterate, or you can send a new message to refine your prompt. [Configure max requests]({0}).',
				args: [`command:workbench.action.openSettings?${encodeURIComponent('["chat.agent.maxRequests"]')}`],
				comment: 'Link to workbench settings for chat.maxRequests, which controls the maximum number of requests Teenva AI will make before stopping. This is used in the tool calling loop to determine when to stop iterating on a problem.'
			}));
			messageString.isTrusted = { enabledCommands: ['workbench.action.openSettings'] };

			stream.confirmation(
				l10n.t('Continue to iterate?'),
				messageString,
				{ copilotRequestedRoundLimit: Math.round(this.options.toolCallLimit * 3 / 2) } satisfies IToolCallIterationIncrease,
				[
					l10n.t('Continue'),
					cancelText(),
				]
			);
		}

		lastResult.chatResult = {
			...lastResult.chatResult,
			metadata: {
				...lastResult.chatResult?.metadata,
				maxToolCallsExceeded: true
			} satisfies Partial<IResultMetadata>,
		};

		return lastResult;
	}

	/** Runs a single iteration of the tool calling loop. */
	public async runOne(outputStream: ChatResponseStream | undefined, iterationNumber: number, token: CancellationToken): Promise<IToolCallSingleResult> {
		const codingAgentRoundStart = Date.now();
		this.codingAgentRoundTiming = undefined;
		// The first iteration of a turn starts a fresh credit total. Resetting here
		// (rather than only in run()) keeps runOne() correct when called standalone.
		if (iterationNumber === 0) {
			this._accumulatedCopilotCredits = undefined;
			const blocked = await this.codingAgentPolicies()?.beginTurn();
			if (blocked) {
				outputStream?.markdown(blocked);
				this.codingAgentHardStop = blocked;
				this.codingAgentStopReason = 'error';
				return {
					response: {
						type: ChatFetchResponseType.Failed,
						reason: blocked,
						requestId: this.options.request.id,
						serverRequestId: undefined,
					},
					round: new ToolCallRound(blocked, []),
					hadIgnoredFiles: false,
					lastRequestMessages: [],
					availableTools: [],
				};
			}
		}
		let availableTools = await this.getAvailableTools(outputStream, token);

		// Emit tools_available on the agent span once, before the first CHAT span
		// starts in fetch(). This lets the debug logger write tools_*.json early.
		if (!this.toolsAvailableEmitted && this.agentSpan && availableTools.length > 0) {
			this.toolsAvailableEmitted = true;
			const toolDefsJson = stringifyToolDefinitionsForOTel(availableTools);
			if (toolDefsJson) {
				this.agentSpan.addEvent('tools_available', {
					toolDefinitions: truncateForOTel(toolDefsJson),
					...(this.chatSessionIdForTools ? { [CopilotChatAttr.CHAT_SESSION_ID]: this.chatSessionIdForTools } : {}),
				});
			}
		}

		const context = this.createPromptContext(availableTools, outputStream);
		const isContinuation = context.isContinuation || false;
		markChatExt(this.options.conversation.sessionId, ChatExtPerfMark.WillBuildPrompt);
		let buildPromptResult: IBuildPromptResult;
		// Resolve a (cheap, cached) endpoint up front so the keep-alive can decide whether
		// to arm before buildPrompt2 runs. `startBuildPromptKeepAlive` bails fast on
		// non-Anthropic families and when the experiment is off, so the flag-off path stays
		// a no-op. Kept as a *separate* lookup from the tokenizer endpoint below so the
		// rest of runOne is byte-for-byte identical to upstream.
		const keepAliveEndpoint = await this._endpointProvider.getChatEndpoint(this.options.request);
		const keepAlive = this.startBuildPromptKeepAlive(token, keepAliveEndpoint);
		try {
			buildPromptResult = await this.buildPrompt2(context, outputStream, token);
		} finally {
			keepAlive.dispose();
			markChatExt(this.options.conversation.sessionId, ChatExtPerfMark.DidBuildPrompt);
		}
		this.throwIfCancelled(token);
		if (this.codingAgentCleanStop) {
			const text = this.toolCallRounds.map(round => round.response).filter(part => part.trim().length > 0).at(-1) ?? '';
			return {
				response: {
					type: ChatFetchResponseType.Success,
					value: text,
					requestId: this.options.request.id,
					serverRequestId: undefined,
					usage: undefined,
					resolvedModel: this.options.request.model?.id ?? 'teenva-ai',
				},
				round: new ToolCallRound(text, []),
				hadIgnoredFiles: buildPromptResult.hasIgnoredFiles,
				lastRequestMessages: buildPromptResult.messages,
				availableTools,
			};
		}
		if (this.codingAgentHardStop) {
			const reason = this.codingAgentHardStop;
			return {
				response: {
					type: ChatFetchResponseType.Failed,
					reason,
					requestId: this.options.request.id,
					serverRequestId: undefined,
				},
				round: new ToolCallRound(reason, []),
				hadIgnoredFiles: buildPromptResult.hasIgnoredFiles,
				lastRequestMessages: buildPromptResult.messages,
				availableTools,
			};
		}
		this.turn.addReferences(buildPromptResult.references);
		// Possible the tool call resulted in new tools getting added.
		availableTools = await this.getAvailableTools(outputStream, token);

		// Ensure task_complete is available in autopilot mode so the model can signal completion
		availableTools = this.ensureCachedOutputTool(this.ensureVoiceProgressTool(this.ensureAutopilotTools(availableTools)));

		const isToolInputFailure = buildPromptResult.metadata.get(ToolFailureEncountered);
		if (isToolInputFailure) {
			this.reportVoiceProgress(outputStream, 'recovering');
		}
		const conversationSummary = buildPromptResult.metadata.get(SummarizedConversationHistoryMetadata);
		if (conversationSummary) {
			this.turn.setMetadata(conversationSummary);
		}

		// Find the latest summarized round.
		let summarizedAtRoundId: string | undefined;
		for (let i = this.toolCallRounds.length - 1; i >= 0; i--) {
			if (this.toolCallRounds[i].summary) {
				summarizedAtRoundId = this.toolCallRounds[i].id;
				break;
			}
		}
		if (!summarizedAtRoundId) {
			for (const turn of [...context.history].reverse()) {
				for (const round of [...turn.rounds].reverse()) {
					if (round.summary) {
						summarizedAtRoundId = round.id;
						break;
					}
				}
				if (summarizedAtRoundId) {
					break;
				}
			}
		}

		const endpoint = await this._endpointProvider.getChatEndpoint(this.options.request);
		const tokenizer = endpoint.acquireTokenizer();
		const promptTokenLength = await tokenizer.countMessagesTokens(buildPromptResult.messages);
		const toolTokenCount = availableTools.length > 0 ? await tokenizer.countToolTokens(availableTools) : 0;
		this.throwIfCancelled(token);
		this._onDidBuildPrompt.fire({ result: buildPromptResult, tools: availableTools, promptTokenLength, toolTokenCount });
		this._logService.trace('Built prompt');

		// Tool calls happen during prompt building. Check yield again here to see if we should abort prior to sending off the next request.
		if (iterationNumber > 0 && this.options.yieldRequested?.()) {
			throw new CancellationError();
		}

		// todo@connor4312: can interaction outcome logic be implemented in a more generic way?
		const interactionOutcomeComputer = new InteractionOutcomeComputer(this.options.interactionContext);

		const that = this;
		const responseProcessor = new class implements IResponseProcessor {

			private readonly context = new ResponseProcessorContext(that.options.conversation.sessionId, that.turn, buildPromptResult.messages, interactionOutcomeComputer);

			async processResponse(_context: unknown, inputStream: AsyncIterable<IResponsePart>, responseStream: ChatResponseStream, token: CancellationToken): Promise<ChatResult | void> {
				let chatResult: ChatResult | void = undefined;
				if (that.options.responseProcessor) {
					chatResult = await that.options.responseProcessor.processResponse(this.context, inputStream, responseStream, token);
				} else {
					const subagentInvocationId = getSubAgentInvocationId(context);
					const responseProcessor = that._instantiationService.createInstance(PseudoStopStartResponseProcessor, [], undefined, {
						subagentInvocationId,
						hiddenToolNames: that.isVoiceProgressEnabled() ? new Set([ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME]) : undefined,
					});
					await responseProcessor.processResponse(this.context, inputStream, responseStream, token);
				}
				return chatResult;
			}
		}();

		this._logService.trace('Sending prompt to model');

		const streamParticipants = outputStream ? [outputStream] : [];
		let fetchStreamSource: FetchStreamSource | undefined;
		let processResponsePromise: Promise<ChatResult | void> | undefined;
		let stopEarly = false;
		if (outputStream) {
			this.options.streamParticipants?.forEach(fn => {
				streamParticipants.push(fn(streamParticipants[streamParticipants.length - 1]));
			});
			const stream = streamParticipants[streamParticipants.length - 1];

			fetchStreamSource = new FetchStreamSource();
			processResponsePromise = responseProcessor.processResponse(undefined, fetchStreamSource.stream, stream, token);

			// Allows the response processor to do an early stop of the LLM request.
			processResponsePromise.finally(() => {
				// The response processor indicates that it has finished processing the response,
				// so let's stop the request if it's still in flight.
				stopEarly = true;
			});
		}

		if (buildPromptResult.messages.length === 0) {
			// /fixTestFailure relies on this check running after processResponse
			fetchStreamSource?.resolve();
			await processResponsePromise;
			await finalizeStreams(streamParticipants);
			throw new EmptyPromptError();
		}

		const promptContextTools = availableTools.length ? availableTools.map(toolInfo => {
			return {
				name: toolInfo.name,
				description: toolInfo.description,
				parameters: toolInfo.inputSchema,
			} satisfies OpenAiFunctionDef;
		}) : undefined;

		let statefulMarker: string | undefined;
		const toolCalls: IToolCall[] = [];
		let thinkingItem: ThinkingDataItem | undefined;
		const shouldDisableThinking = isContinuation && isAnthropicFamily(endpoint) && !ToolCallingLoop.messagesContainThinking(buildPromptResult.messages);
		const enableThinking = !shouldDisableThinking;
		let phase: string | undefined;
		let compaction: OpenAIContextManagementResponse | undefined;
		markChatExt(this.options.conversation.sessionId, ChatExtPerfMark.WillFetch);
		let codingAgentFirstTokenAt: number | undefined;
		const fetchOptions: ToolCallingLoopFetchOptions = {
			messages: this.applyMessagePostProcessing(buildPromptResult.messages, { stripOrphanedToolCalls: isGeminiFamily(endpoint) }),
			turnId: this.options.request.id,
			topLevelTurnId: this.options.request.parentRequestId ?? this.turn.id,
			summarizedAtRoundId,
			finishedCb: async (text, index, delta) => {
				if (delta.retryReason) {
					codingAgentFirstTokenAt = undefined;
					// The fetcher is starting a new attempt of this round. Discard the
					// abandoned attempt's state before recording or executing its retry.
					toolCalls.length = 0;
					thinkingItem = undefined;
					statefulMarker = undefined;
					phase = undefined;
					compaction = undefined;
				}
				if (codingAgentFirstTokenAt === undefined && (text.length > 0 || delta.copilotToolCalls?.length || delta.thinking)) {
					codingAgentFirstTokenAt = Date.now();
				}
				fetchStreamSource?.update(text, delta);
				if (delta.copilotToolCalls) {
					toolCalls.push(...delta.copilotToolCalls.map((call): IToolCall => ({
						...call,
						id: this.createInternalToolCallId(call.id),
						arguments: call.arguments === '' ? '{}' : call.arguments
					})));
				}
				if (delta.statefulMarker) {
					statefulMarker = delta.statefulMarker;
				}
				if (delta.thinking) {
					thinkingItem = ThinkingDataItem.createOrUpdate(thinkingItem, delta.thinking);
				}
				if (delta.phase) {
					phase = delta.phase;
				}
				if (delta.contextManagement && isOpenAIContextManagementResponse(delta.contextManagement)) {
					compaction = delta.contextManagement;
				}
				return stopEarly ? text.length : undefined;
			},
			requestOptions: {
				tools: promptContextTools?.map(tool => ({
					function: {
						name: tool.name,
						description: tool.description,
						parameters: tool.parameters && Object.keys(tool.parameters).length ? tool.parameters : undefined
					},
					type: 'function',
				})),
			},
			userInitiatedRequest: (iterationNumber === 0 && !isContinuation && !this.options.request.subAgentInvocationId && !this.options.request.isSystemInitiated) || this.stopHookUserInitiated,
			iterationNumber,
			modelCapabilities: {
				enableThinking,
			},
			// The endpoint reads these to name the phase for the server and to switch to the fallback model.
			customMetadata: useCopilotAgentLoop() ? {
				teenvaMode: this.options.request.modeInstructions2?.name,
				teenvaPermission: this.options.request.permissionLevel,
				teenvaStepReasoning: this.options.request.subAgentInvocationId ? undefined : this.codingAgentPolicies()?.nextStepReasoning(endpoint.model, this.turn.request.message),
				teenvaFallbackModel: fallbackModelFor(this.autopilotRetryCount, teenvaFallbackModel()),
			} : undefined,
		};
		const codingAgentFetchStart = Date.now();
		const fetchResult = await this.fetch(fetchOptions, token).finally(() => {
			this.stopHookUserInitiated = false;
		});
		const codingAgentFetchEnd = Date.now();
		if (useCopilotAgentLoop()) {
			this.codingAgentRoundTiming = roundTimingFields({
				roundStart: codingAgentRoundStart,
				fetchStart: codingAgentFetchStart,
				firstTokenAt: codingAgentFirstTokenAt,
				fetchEnd: codingAgentFetchEnd,
				previousFetchEnd: this.codingAgentPreviousFetchEnd,
				usage: fetchResult.type === ChatFetchResponseType.Success ? fetchResult.usage : undefined,
			});
			this.codingAgentPreviousFetchEnd = codingAgentFetchEnd;
		}
		this.processVoiceProgressToolCalls(outputStream, toolCalls);
		markChatExt(this.options.conversation.sessionId, ChatExtPerfMark.DidFetch);

		// Store the server-echoed headerRequestId from the fetch response for subagent telemetry linking.
		// Prefer serverRequestId (the server's x-request-id response header) because it matches
		// chatCompletion.requestId.headerRequestId which is reported as `requestId` in response.success.
		// Fall back to requestId (client-generated UUID) if the server didn't echo the header.
		// Use || instead of ?? because getRequestId() returns '' for missing headers.
		if (fetchResult.type === ChatFetchResponseType.Success) {
			this.lastHeaderRequestId = fetchResult.serverRequestId || fetchResult.requestId;
			this.lastModelCallId = fetchResult.modelCallId;
		}

		// Cache the full fetch options so the next iteration's keep-alive probes can
		// reuse them as a cache-warming prefix while buildPrompt2 is awaiting slow
		// tool calls. The options include already-post-processed messages so probes
		// apply the same validation/stripping (e.g. stripOrphanedToolCalls for Gemini).
		this.lastFetchOptions = fetchOptions;

		const promptTokenDetails = await computePromptTokenDetails({
			messages: buildPromptResult.messages,
			tokenizer,
			tools: availableTools,
		});
		fetchStreamSource?.resolve();
		const chatResult = await processResponsePromise ?? undefined;

		// Report token usage to the stream for rendering the context window widget
		const stream = streamParticipants[streamParticipants.length - 1];
		if (fetchResult.type === ChatFetchResponseType.Success && fetchResult.usage && stream) {
			// Credits are billed per model call and a single turn can make many calls.
			// Accumulate so the per-request usage reflects the whole turn (and the
			// session cost sums correctly) instead of only the final call's credits.
			const callCredits = nanoAiuToCredits(fetchResult.usage.copilot_usage?.total_nano_aiu);
			if (callCredits !== undefined) {
				this._accumulatedCopilotCredits = (this._accumulatedCopilotCredits ?? 0) + callCredits;
			}
			if (this.shouldReportUsageToContextWidget()) {
				stream.usage({
					completionTokens: fetchResult.usage.completion_tokens,
					promptTokens: fetchResult.usage.prompt_tokens,
					outputBuffer: endpoint.maxOutputTokens,
					copilotCredits: this._accumulatedCopilotCredits,
					promptTokenDetails,
				});
			} else if (this._accumulatedCopilotCredits !== undefined) {
				// Subagent request: report only the running credit (AIC) total, with
				// no token counts, so the subagent tool can surface its own cost on
				// hover. The core RunSubagentTool intercepts this usage part and does
				// not forward it to the parent request, so the parent context-window
				// widget and token counts stay isolated to the parent turn.
				stream.usage({
					completionTokens: 0,
					promptTokens: 0,
					copilotCredits: this._accumulatedCopilotCredits,
				});
			}
		}

		// Validate authentication session upgrade and handle accordingly
		if (
			outputStream &&
			toolCalls.some(tc => tc.name === ToolName.Codebase) &&
			await this._authenticationChatUpgradeService.shouldRequestPermissiveSessionUpgrade()
		) {
			this._authenticationChatUpgradeService.showPermissiveSessionUpgradeInChat(outputStream, this.options.request);
			throw new ToolCallCancelledError(new CancellationError());
		}

		await finalizeStreams(streamParticipants);
		this._onDidReceiveResponse.fire({ interactionOutcome: interactionOutcomeComputer, response: fetchResult, toolCalls });

		this.turn.setMetadata(interactionOutcomeComputer.interactionOutcome);

		const toolInputRetry = isToolInputFailure ? (this.toolCallRounds.at(-1)?.toolInputRetry || 0) + 1 : 0;
		if (fetchResult.type === ChatFetchResponseType.Success) {
			if (fetchResult.usage) {
				this.turn.setMetadata(new TurnTokenUsageMetadata(
					fetchResult.usage.prompt_tokens,
					fetchResult.usage.completion_tokens
				));
			}

			thinkingItem?.updateWithFetchResult(fetchResult);

			// Log the assistant message to the transcript
			const transcriptToolRequests: ToolRequest[] = toolCalls
				.filter(toolCall => toolCall.name !== ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME)
				.map(tc => ({
				toolCallId: tc.id,
				name: tc.name,
				arguments: tc.arguments,
				type: 'function' as const,
				}));
			this._sessionTranscriptService.logAssistantMessage(
				this.options.conversation.sessionId,
				fetchResult.value,
				transcriptToolRequests,
				thinkingItem ? (Array.isArray(thinkingItem.text) ? thinkingItem.text.join('') : thinkingItem.text) : undefined,
			);

			return {
				response: fetchResult,
				round: setGitHubCopilotRequestTeForRound(ToolCallRound.create({
					response: fetchResult.value,
					toolCalls,
					toolInputRetry,
					statefulMarker,
					statefulMarkerSummarizedAtRoundId: statefulMarker && endpoint.isExtensionContributed ? summarizedAtRoundId : undefined,
					thinking: thinkingItem,
					phase,
					modelId: endpoint.model,
					originApi: asThinkingOriginApi(endpoint.apiType),
					compaction,
				}), fetchResult.gitHubCopilotRequestTe),
				chatResult,
				hadIgnoredFiles: buildPromptResult.hasIgnoredFiles,
				lastRequestMessages: buildPromptResult.messages,
				availableTools,
			};
		}

		const lengthText = useCopilotAgentLoop() && fetchResult.type === ChatFetchResponseType.Length
			? fetchResult.truncatedValue
			: '';
		return {
			response: fetchResult,
			hadIgnoredFiles: buildPromptResult.hasIgnoredFiles,
			lastRequestMessages: buildPromptResult.messages,
			availableTools,
			round: new ToolCallRound(lengthText, toolCalls, toolInputRetry),
		};
	}

	/**
	 * Sometimes 4o reuses tool call IDs, so make sure they are unique. Really we should restructure how tool calls and results are represented
	 * to not expect them to be globally unique.
	 */
	private createInternalToolCallId(toolCallId: string): string {
		// Note- if this code is ever removed, these IDs will still exist in persisted session metadata!
		return toolCallId + `__vscode-${ToolCallingLoop.NextToolCallId++}`;
	}

	private applyMessagePostProcessing(messages: Raw.ChatMessage[], options?: { stripOrphanedToolCalls?: boolean }): Raw.ChatMessage[] {
		return this.validateToolMessages(
			ToolCallingLoop.stripInternalToolCallIds(messages), options);
	}

	public static stripInternalToolCallIds(messages: Raw.ChatMessage[]): Raw.ChatMessage[] {
		return messages.map(m => {
			if (m.role === Raw.ChatRole.Assistant) {
				return {
					...m,
					toolCalls: m.toolCalls?.map(tc => ({
						...tc,
						id: tc.id.split('__vscode-')[0]
					}))
				};
			} else if (m.role === Raw.ChatRole.Tool) {
				return {
					...m,
					toolCallId: m.toolCallId?.split('__vscode-')[0]
				};
			}

			return m;
		});
	}

	public static messagesContainThinking(messages: Raw.ChatMessage[]): boolean {
		let lastUserMessageIndex = -1;
		for (let i = messages.length - 1; i >= 0; i--) {
			if (messages[i].role === Raw.ChatRole.User) {
				lastUserMessageIndex = i;
				break;
			}
		}

		// If no user message found, return false to disable thinking
		if (lastUserMessageIndex === -1) {
			return false;
		}

		for (let i = lastUserMessageIndex + 1; i < messages.length; i++) {
			const m = messages[i];
			if (m.role !== Raw.ChatRole.Assistant) {
				continue;
			}
			return Array.isArray(m.content) && m.content.some(part =>
				part.type === Raw.ChatCompletionContentPartKind.Opaque && rawPartAsThinkingData(part) !== undefined
			);
		}
		return false;
	}

	/**
	 * Apparently we can render prompts which have a tool message which is out of place.
	 * Don't know why this is happening, but try to detect this and fix it up.
	 *
	 * Validates tool messages in the conversation, ensuring:
	 * 1. Tool result messages have a matching tool_call in the preceding assistant message
	 * 2. (When stripOrphanedToolCalls is set) Every tool_call in an assistant message has
	 *    a matching tool result message. This prevents errors with models like Gemini which
	 *    strictly require 1:1 function_call ↔ function_response pairing.
	 *
	 * Returns the validated messages and an array of reasons for any corrections made.
	 */
	public static validateToolMessagesCore(messages: Raw.ChatMessage[], options?: { stripOrphanedToolCalls?: boolean }): { messages: Raw.ChatMessage[]; filterReasons: string[]; strippedToolCallCount: number } {
		const filterReasons: string[] = [];
		let strippedToolCallCount = 0;
		let previousAssistantMessage: Raw.AssistantChatMessage | undefined;
		const filtered = messages.filter(m => {
			if (m.role === Raw.ChatRole.Assistant) {
				previousAssistantMessage = m;
			} else if (m.role === Raw.ChatRole.Tool) {
				if (!previousAssistantMessage) {
					// No previous assistant message
					filterReasons.push('noPreviousAssistantMessage');
					return false;
				}

				if (!previousAssistantMessage.toolCalls?.length) {
					// The assistant did not call any tools
					filterReasons.push('noToolCalls');
					return false;
				}

				const toolCall = previousAssistantMessage.toolCalls.find(tc => tc.id === m.toolCallId);
				if (!toolCall) {
					// This tool call is excluded
					return false;
				}
			}

			return true;
		});

		// Second pass: strip tool_calls from assistant messages that lack matching tool result messages.
		// This prevents sending orphaned tool_calls that would cause errors with models like Gemini
		// which strictly require every function_call to have a corresponding function_response.
		// Gated behind stripOrphanedToolCalls to limit scope to models that need it.
		if (!options?.stripOrphanedToolCalls) {
			return { messages: filtered, filterReasons, strippedToolCallCount };
		}

		for (let i = 0; i < filtered.length; i++) {
			const m = filtered[i];
			if (m.role !== Raw.ChatRole.Assistant || !m.toolCalls?.length) {
				continue;
			}

			// Collect tool result IDs that follow this assistant message (up to the next assistant message)
			const toolResultIds = new Set<string>();
			for (let j = i + 1; j < filtered.length; j++) {
				const next = filtered[j];
				if (next.role === Raw.ChatRole.Assistant) {
					break;
				}
				if (next.role === Raw.ChatRole.Tool && next.toolCallId !== undefined) {
					toolResultIds.add(next.toolCallId);
				}
			}

			const orphanedToolCalls = m.toolCalls.filter(tc => !toolResultIds.has(tc.id));
			if (orphanedToolCalls.length > 0) {
				strippedToolCallCount += orphanedToolCalls.length;
				const validToolCalls = m.toolCalls.filter(tc => toolResultIds.has(tc.id));
				// Mutate in place — the assistant message was already shallow-copied by stripInternalToolCallIds
				(m as Mutable<Raw.AssistantChatMessage>).toolCalls = validToolCalls.length > 0 ? validToolCalls : undefined;
			}
		}

		return { messages: filtered, filterReasons, strippedToolCallCount };
	}

	private validateToolMessages(messages: Raw.ChatMessage[], options?: { stripOrphanedToolCalls?: boolean }): Raw.ChatMessage[] {
		const { messages: filtered, filterReasons, strippedToolCallCount } = ToolCallingLoop.validateToolMessagesCore(messages, options);

		if (filterReasons.length || strippedToolCallCount > 0) {
			const allReasons = strippedToolCallCount > 0 ? [...filterReasons, `orphanedToolCalls:${strippedToolCallCount}`] : filterReasons;
			const filterReasonsStr = allReasons.join(', ');
			this._logService.warn('Filtered invalid tool messages: ' + filterReasonsStr);
			/* __GDPR__
					"toolCalling.invalidToolMessages" : {
						"owner": "roblourens",
						"comment": "Provides info about invalid tool messages that were rendered in a prompt",
						"filterReasons": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Reasons for filtering the messages and stripping orphaned tool calls." },
						"filterCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "Count of filtered messages." },
						"strippedToolCallCount": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "isMeasurement": true, "comment": "Count of orphaned tool_calls stripped from assistant messages." }
					}
				*/
			this._telemetryService.sendMSFTTelemetryEvent('toolCalling.invalidToolMessages', {
				filterReasons: filterReasonsStr,
			}, {
				filterCount: filterReasons.length,
				strippedToolCallCount,
			});
		}

		return filtered;
	}

	/**
	 * While `buildPrompt2` is awaiting slow tool calls (e.g. long-running subagents),
	 * the prompt cache on the model side can expire. This sets up a periodic side-channel
	 * `fetch` that re-sends the previous turn's messages plus a dummy "Still working"
	 * user message so that the server keeps the cache prefix warm.
	 *
	 * - Fires every {@link KEEP_ALIVE_INTERVAL_MS} starting 4 minutes after `buildPrompt2`
	 *   is called (so a fast render incurs no probe).
	 * - Stops after the configured max probes limit is reached.
	 * - Probes are pure side-channel: results are discarded, no mutation of
	 *   `toolCallRounds`, `toolCallResults`, or `conversation`. Nothing to "slice off".
	 * - The first chunk of any probe response causes the network layer to stop reading
	 *   (we only need the server to ingest the prefix to refresh its cache).
	 *
	 * Returns a disposable that clears the timer and cancels any in-flight probe.
	 */
	private startBuildPromptKeepAlive(parentToken: CancellationToken, endpoint: IChatEndpoint): IDisposable {
		// Only Anthropic-family models benefit from this side-channel cache warming today;
		// other providers' caches behave differently and probes would just be wasted requests.
		// Checked before the config lookup so non-Anthropic flows skip the experiment evaluation entirely.
		if (!isAnthropicFamily(endpoint)) {
			return Disposable.None;
		}

		if (!this._configurationService.getExperimentBasedConfig(ConfigKey.Advanced.LongToolCallCachePreservation, this._experimentationService)) {
			return Disposable.None;
		}

		const baseFetchOptions = this.lastFetchOptions;
		// Nothing useful to send if we haven't rendered a prompt yet (first iteration).
		if (!baseFetchOptions || baseFetchOptions.messages.length === 0) {
			return Disposable.None;
		}

		// Only keep the cache warm when the round we're currently awaiting includes an
		// execution subagent, which is the primary source of long tool-call durations
		// that cause cache expiry. Scoping to the latest round (vs. any past round in the
		// turn) avoids firing probes for fast tool calls that follow an earlier subagent.
		const latestRound = this.toolCallRounds[this.toolCallRounds.length - 1];
		const hasExecutionSubagent = latestRound?.toolCalls.some(tc => tc.name === ToolName.ExecutionSubagent) ?? false;
		if (!hasExecutionSubagent) {
			return Disposable.None;
		}

		const maxProbes = this._configurationService.getExperimentBasedConfig(ConfigKey.Advanced.LongToolCallCachePreservationMaxProbes, this._experimentationService);
		const inFlight = new Set<CancellationTokenSource>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let disposed = false;
		let probeCount = 0;

		const probe = async () => {
			if (disposed || parentToken.isCancellationRequested) {
				return;
			}
			if (probeCount >= maxProbes) {
				this._logService.info(`[ToolCallingLoop] Keep-alive: max probes reached (${probeCount}), stopping`);
				return;
			}
			probeCount++;

			const cts = new CancellationTokenSource(parentToken);
			inFlight.add(cts);

			// Reuse the already-post-processed messages from the last real fetch so
			// the same validation/stripping (e.g. stripOrphanedToolCalls for Gemini)
			// is applied. Only append a dummy user message if the last message was
			// from the assistant.
			const processedMessages = baseFetchOptions.messages;
			const lastMessage = processedMessages[processedMessages.length - 1];
			const probeMessages: Raw.ChatMessage[] = lastMessage.role === Raw.ChatRole.Assistant
				? [
					...processedMessages,
					{
						role: Raw.ChatRole.User,
						content: [{ type: Raw.ChatCompletionContentPartKind.Text, text: 'Still working' }],
					},
				]
				: [...processedMessages];

			this._logService.info(`[ToolCallingLoop] Keep-alive: sending probe ${probeCount}/${maxProbes}`);
			try {
				await this.fetch({
					...baseFetchOptions,
					messages: probeMessages,
					finishedCb: async () => 1, // returning any number (vs undefined) stops reading on the first chunk; constant 1 avoids the empty-string edge case where text.length would be 0
					userInitiatedRequest: false,
					isKeepAliveProbe: true,
				}, cts.token);
			} catch (err) {
				if (!isCancellationError(err)) {
					this._logService.warn(`[ToolCallingLoop] Keep-alive probe failed: ${err instanceof Error ? err.message : String(err)}`);
				}
			} finally {
				inFlight.delete(cts);
				cts.dispose();
			}

			if (!disposed && !parentToken.isCancellationRequested) {
				schedule();
			}
		};

		const schedule = () => {
			timer = setTimeout(probe, ToolCallingLoop.KEEP_ALIVE_INTERVAL_MS);
		};

		schedule();

		return {
			dispose: () => {
				disposed = true;
				if (timer) {
					clearTimeout(timer);
					timer = undefined;
				}
				for (const cts of inFlight) {
					cts.cancel();
					cts.dispose();
				}
				inFlight.clear();
			},
		};
	}

	/** Coding-agent policies for this turn. Undefined while `teenva.agent.useCopilotLoop` is off. */
	protected codingAgentPolicies(): CodingAgentTurn | undefined {
		if (!useCopilotAgentLoop()) {
			return undefined;
		}
		if (!this.codingAgentTurnState) {
			this.codingAgentTurnState = createCodingAgentTurn(
				this.options.conversation.sessionId,
				this.options.interactionContext?.fsPath,
				line => this._logService.info(line),
			);
		}
		this.codingAgentTurnState.setTurnMode(this.options.request.modeInstructions2?.name);
		if (!this.options.request.subAgentInvocationId) {
			const first = !this.codingAgentTurnState.promptSet;
			this.codingAgentTurnState.setTurnPrompt(this.turn.request.message, this.usesAgentMemory());
			if (first && this.codingAgentTurnState.hasMemory) {
				const ignore = this._instantiationService.invokeFunction(accessor => accessor.get(IIgnoreService));
				this.codingAgentTurnState.setMemoryExclusion(file => ignore.isCopilotIgnored(URI.file(file)));
			}
		}
		return this.codingAgentTurnState;
	}

	/** One request with fresh context and no tools, for the independent review. Never throws: undefined means there is no answer. */
	private async askCodingAgentReviewer(system: string, prompt: string, tools: ReviewTools, outputStream: ChatResponseStream | undefined, token: CancellationToken): Promise<string | undefined> {
		const source = new CancellationTokenSource(token);
		const timer = setTimeout(() => source.cancel(), ToolCallingLoop.CODING_AGENT_REVIEW_TIMEOUT_MS);
		const started = Date.now();
		const messages: Raw.ChatMessage[] = [
			{ role: Raw.ChatRole.System, content: [toTextPart(system)] },
			{ role: Raw.ChatRole.User, content: [toTextPart(prompt)] },
		];
		try {
			outputStream?.progress(l10n.t('Reviewing the changes'));
			const endpoint = await this._endpointProvider.getChatEndpoint(this.options.request);
			let left = ToolCallingLoop.CODING_AGENT_REVIEW_READ_CHARS;
			for (let round = 1; !source.token.isCancellationRequested; round++) {
				const answerNow = round > ToolCallingLoop.CODING_AGENT_REVIEW_ROUNDS || left <= 0 || Date.now() - started > ToolCallingLoop.CODING_AGENT_REVIEW_READING_MS;
				if (answerNow) {
					messages.push({ role: Raw.ChatRole.User, content: [toTextPart(FRESH_REVIEW_ANSWER_NOW)] });
				}
				const calls: ICopilotToolCall[] = [];
				const definitions = Array.isArray(tools?.definitions) ? tools.definitions : [];
				const response = await endpoint.makeChatRequest2({
					debugName: 'teenvaReview',
					messages: [...messages],
					finishedCb: async (_text, _index, delta) => {
						if (delta.retryReason) {
							calls.length = 0;
						}
						calls.push(...delta.copilotToolCalls ?? []);
						return undefined;
					},
					location: ChatLocation.Agent,
					ignoreStatefulMarker: true,
					userInitiatedRequest: false,
					requestOptions: {
						// Room for the model to think first. A reply that is cut off counts as no answer.
						max_tokens: 8_000,
						max_completion_tokens: 8_000,
						...(answerNow || definitions.length === 0 ? {} : { tools: definitions.map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })) }),
					},
					// The Ask profile: the server adds the read-only rules instead of the ones for making changes.
					customMetadata: { teenvaMode: 'Ask' },
				}, source.token);
				if (response.type !== ChatFetchResponseType.Success) {
					return undefined;
				}
				if (answerNow || calls.length === 0) {
					return response.value;
				}
				messages.push({
					role: Raw.ChatRole.Assistant,
					content: response.value ? [toTextPart(response.value)] : [],
					toolCalls: calls.map(call => ({ type: 'function', id: call.id, function: { name: call.name, arguments: call.arguments || '{}' } })),
				});
				for (const [index, call] of calls.entries()) {
					const output = index < ToolCallingLoop.CODING_AGENT_REVIEW_CALLS_PER_ROUND && left > 0
						? await raceCancellation(tools.run(call.name, call.arguments), source.token) ?? ''
						: 'Not run: too much was read at once.';
					const shown = output.length > left && left > 0 ? `${output.slice(0, left)}\n(cut)` : output;
					left -= shown.length;
					messages.push({ role: Raw.ChatRole.Tool, toolCallId: call.id, content: [toTextPart(shown)] });
				}
			}
			return undefined;
		} catch (err) {
			this._logService.warn(`[ToolCallingLoop] Independent review request failed: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		} finally {
			clearTimeout(timer);
			source.dispose(true);
		}
	}

	/**
	 * Compacts an over-budget prompt before the request, and retries once after a context overflow.
	 * When the coding-agent loop is off this is a single send.
	 */
	protected async finishCodingAgentFetch(
		messages: Raw.ChatMessage[],
		endpoint: IChatEndpoint,
		location: ChatLocation,
		token: CancellationToken,
		send: (messages: Raw.ChatMessage[]) => Promise<ChatResponse>,
	): Promise<ChatResponse> {
		const agent = this.codingAgentPolicies();
		if (!agent) {
			return send(messages);
		}
		const blocked = await agent.submitPromptOnce();
		if (blocked) {
			this.codingAgentHardStop = blocked;
			this.codingAgentStopReason = 'error';
			return {
				type: ChatFetchResponseType.Failed,
				reason: blocked,
				requestId: this.options.request.id,
				serverRequestId: undefined,
			};
		}
		const note = agent.takePromptNote();
		let next = note ? appendCodingAgentPromptNote(messages, note) : messages;
		const compacted = await agent.compactIfNeeded(next, endpoint, location, token);
		if (compacted) {
			next = compacted;
		}
		let response = await send(next);
		if (!isCodingAgentContextOverflow(response)) {
			agent.notePromptTokens(next, response.type === ChatFetchResponseType.Success ? response.usage?.prompt_tokens : undefined);
			return response;
		}
		if (agent.overflowRetried()) {
			return codingAgentOverflowStop(response);
		}
		agent.markOverflowRetried();
		const retried = await agent.compactAfterOverflow(next, endpoint, location, token);
		if (!retried) {
			return codingAgentOverflowStop(response);
		}
		response = await send(retried);
		if (isCodingAgentContextOverflow(response)) {
			return codingAgentOverflowStop(response);
		}
		return response;
	}

	private async finishCodingAgentTurn(last: IToolCallSingleResult | undefined, token: CancellationToken, failed: boolean): Promise<void> {
		const agent = this.codingAgentTurnState ?? this.codingAgentPolicies();
		if (!agent) {
			return;
		}
		try {
			await agent.endTurn(codingAgentTurnKind(token, last, failed));
			await agent.archivePrompt(last?.lastRequestMessages ?? [], last?.round.response || undefined);
		} catch (err) {
			this._logService.warn(`[ToolCallingLoop] Coding-agent session archive failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			agent.release();
		}
	}

	private queueCodingAgentMetrics(result: IToolCallSingleResult): void {
		if (!useCopilotAgentLoop()) {
			return;
		}
		this.codingAgentPendingMetrics = { result, retryClass: 'none', timing: this.codingAgentRoundTiming };
	}

	private noteCodingAgentRetry(retryClass: string): void {
		if (this.codingAgentPendingMetrics) {
			this.codingAgentPendingMetrics.retryClass = retryClass;
		}
	}

	/** Writes the queued model turn. No-op when nothing is queued. */
	private async commitCodingAgentMetrics(stopReason: string, retryClass?: string): Promise<void> {
		const pending = this.codingAgentPendingMetrics;
		if (!pending || !useCopilotAgentLoop()) {
			return;
		}
		this.codingAgentPendingMetrics = undefined;
		const agent = this.codingAgentTurnState ?? this.codingAgentPolicies();
		if (!agent) {
			return;
		}
		const response = pending.result.response;
		const providerInputTokens = response.type === ChatFetchResponseType.Success ? response.usage?.prompt_tokens : undefined;
		const model = pending.result.round.modelId || this.options.request.model?.id || 'unknown';
		try {
			await agent.appendTurnMetrics({
				model,
				turn: Math.max(1, this.toolCallRounds.length),
				toolNames: pending.result.round.toolCalls.map(call => getToolName(call.name)),
				stopReason,
				retryClass: retryClass ?? pending.retryClass,
				providerInputTokens,
				timing: pending.timing,
			});
		} catch (err) {
			this._logService.warn(`[ToolCallingLoop] Coding-agent metrics failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** Loop detection, hooks, and the edit-session claim. Runs before prompt build invokes tools. */
	private async gateCodingAgentToolCalls(outputStream: ChatResponseStream | undefined): Promise<void> {
		const agent = this.codingAgentPolicies();
		if (!agent) {
			return;
		}
		const last = this.toolCallRounds.at(-1);
		if (!last) {
			return;
		}
		agent.beginToolRound(last.toolCalls);
		let stopped = false;
		for (const call of last.toolCalls) {
			if (call.name === ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME || this.toolCallResults[call.id]) {
				continue;
			}
			if (stopped) {
				this.seedCodingAgentToolResult(call.id, this.codingAgentHardStop ?? 'Stopped.');
				continue;
			}
			if (isCachedOutputTool(call.name)) {
				const text = agent.readCachedOutput(call.arguments);
				this.seedCodingAgentToolResult(call.id, text);
				const stop = codingAgentToolResultFailed(text, false) ? agent.noteToolFailure() : undefined;
				if (!stop) {
					agent.noteToolSuccess();
				} else {
					this.noteCodingAgentHardStop(stop, 'mistake_limit', outputStream);
					stopped = true;
				}
				continue;
			}
			const own = await agent.ownToolResult(getToolName(call.name), call.arguments);
			if (own !== undefined) {
				this.seedCodingAgentToolResult(call.id, own);
				continue;
			}
			const decision = await agent.decideToolCall({
				id: call.id,
				name: call.name,
				arguments: call.arguments,
				isEdit: isEditingTool(call.name),
				isRead: isCodingAgentReadTool(call.name),
				isSubagent: isCodingAgentSubagentTool(call.name),
			});
			if (!decision.blockMessage) {
				continue;
			}
			this.seedCodingAgentToolResult(call.id, decision.blockMessage);
			if (decision.surface) {
				outputStream?.markdown(decision.blockMessage);
			}
			if (decision.stopTurn) {
				if (decision.stopReason === 'summary_done') {
					this.codingAgentCleanStop = true;
					this.codingAgentStopReason = 'summary_done';
				} else {
					this.codingAgentHardStop = decision.blockMessage;
					this.codingAgentStopReason = decision.stopReason ?? 'error';
				}
				stopped = true;
				continue;
			}
			if (!decision.lessonRefusal) {
				const failureStop = agent.noteToolFailure(decision.heldBack);
				if (failureStop) {
					this.noteCodingAgentHardStop(failureStop, 'mistake_limit', outputStream);
					stopped = true;
				}
			}
		}
	}

	private noteCodingAgentHardStop(message: string, stopReason: string, outputStream: ChatResponseStream | undefined): void {
		this.codingAgentHardStop = message;
		this.codingAgentStopReason = stopReason;
		outputStream?.markdown(message);
	}

	/** Redacts tool text, caches long results, and appends hook notes before the messages are sent. */
	private async decorateCodingAgentToolResults(
		messages: Raw.ChatMessage[],
		failureIds: ReadonlySet<string>,
		cancelledIds: ReadonlySet<string>,
		outputStream: ChatResponseStream | undefined,
	): Promise<void> {
		const agent = this.codingAgentPolicies();
		if (!agent) {
			return;
		}
		const last = this.toolCallRounds.at(-1);
		if (!last) {
			return;
		}
		for (const call of last.toolCalls) {
			if (this.codingAgentResultIdsBeforeBuild.has(call.id) || call.name === ToolCallingLoop.VOICE_PROGRESS_TOOL_NAME) {
				continue;
			}
			const result = this.toolCallResults[call.id];
			if (!result) {
				continue;
			}
			const rendered = codingAgentRenderedToolText(messages, call.id) ?? codingAgentResultText(result);
			const settled = await agent.settleToolResult({
				id: call.id,
				name: call.name,
				arguments: call.arguments,
				isEdit: isEditingTool(call.name),
				isSubagent: isCodingAgentSubagentTool(call.name),
			}, rendered, failureIds.has(call.id) || failureIds.has(call.id.split('__vscode-')[0]), cancelledIds.has(call.id) || cancelledIds.has(call.id.split('__vscode-')[0]));
			if (settled.text !== rendered) {
				replaceCodingAgentToolText(result, messages, call.id, settled.text);
			}
			if (settled.stopMessage && !this.codingAgentHardStop) {
				this.noteCodingAgentHardStop(settled.stopMessage, 'mistake_limit', outputStream);
			}
		}
	}

	private seedCodingAgentToolResult(id: string, text: string): void {
		this.toolCallResults[id] = new LanguageModelToolResult2([new LanguageModelTextPart(text)]);
	}

	private async buildPrompt2(buildPromptContext: IBuildPromptContext, stream: ChatResponseStream | undefined, token: CancellationToken): Promise<IBuildPromptResult> {
		const progress: Progress<ChatResponseReferencePart | ChatResponseProgressPart> = {
			report(obj) {
				stream?.push(obj);
			}
		};

		if (useCopilotAgentLoop()) {
			await this.gateCodingAgentToolCalls(stream);
			this.codingAgentResultIdsBeforeBuild = new Set(Object.keys(this.toolCallResults));
			const tools = buildPromptContext.tools;
			if (tools && this.usesAgentMemory()) {
				// The system prompt only describes the tools that are sent.
				buildPromptContext = { ...buildPromptContext, tools: { ...tools, availableTools: this.codingAgentTools([...tools.availableTools]) } };
			}
		}

		const buildPromptResult = await this.buildPrompt(buildPromptContext, progress, token);
		const alreadyLogged = new Set(Object.keys(this.toolCallResults));
		for (const metadata of buildPromptResult.metadata.getAll(ToolResultMetadata)) {
			this.toolCallResults[metadata.toolCallId] = metadata.result;
		}

		if (useCopilotAgentLoop()) {
			const failureIds = new Set(buildPromptResult.metadata.getAll(ToolFailureEncountered).map(item => item.toolCallId));
			const cancelledIds = new Set(buildPromptResult.metadata.getAll(ToolResultMetadata).filter(item => item.isCancelled).map(item => item.toolCallId));
			await this.decorateCodingAgentToolResults(buildPromptResult.messages, failureIds, cancelledIds, stream);
		}

		const logged = new Set(alreadyLogged);
		for (const metadata of buildPromptResult.metadata.getAll(ToolResultMetadata)) {
			if (logged.has(metadata.toolCallId)) {
				continue;
			}
			logged.add(metadata.toolCallId);
			this.logToolResult(buildPromptContext, metadata);
		}

		if (buildPromptResult.metadata.getAll(ToolResultMetadata).some(r => r.isCancelled)) {
			throw new CancellationError();
		}

		return buildPromptResult;
	}


	private logToolResult(buildPromptContext: IBuildPromptContext, metadata: ToolResultMetadata) {
		const lastTurn = this.toolCallRounds.at(-1);
		let originalCall = lastTurn?.toolCalls.find(tc => tc.id === metadata.toolCallId);
		if (!originalCall) {
			const byRef = buildPromptContext.tools?.toolReferences.find(r => r.id === metadata.toolCallId);
			if (byRef) {
				originalCall = { id: byRef.id, arguments: JSON.stringify(byRef.input), name: byRef.name };
			}
		}

		if (originalCall) {
			this._requestLogger.logToolCall(originalCall.id || generateUuid(), originalCall.name, originalCall.arguments, metadata.result, lastTurn?.thinking);
		}
	}
}

async function finalizeStreams(streams: readonly ChatResponseStream[]) {
	for (const stream of streams) {
		await tryFinalizeResponseStream(stream);
	}
}

function codingAgentTurnKind(token: CancellationToken, last: IToolCallSingleResult | undefined, failed: boolean): 'end' | 'abort' | 'error' {
	if (token.isCancellationRequested) {
		return 'abort';
	}
	if (failed) {
		return 'error';
	}
	if (!last) {
		return 'end';
	}
	if (last.response.type === ChatFetchResponseType.Success) {
		return 'end';
	}
	if (last.response.type === ChatFetchResponseType.Canceled) {
		return 'abort';
	}
	return 'error';
}

function appendCodingAgentPromptNote(messages: Raw.ChatMessage[], note: string): Raw.ChatMessage[] {
	const copy = messages.slice();
	for (let index = copy.length - 1; index >= 0; index--) {
		const message = copy[index];
		if (message.role !== Raw.ChatRole.User || !Array.isArray(message.content)) {
			continue;
		}
		const content = message.content.slice();
		const textParts = content.filter((part): part is Raw.ChatCompletionContentPartText => part.type === Raw.ChatCompletionContentPartKind.Text);
		if (textParts.length === 0) {
			content.push({ type: Raw.ChatCompletionContentPartKind.Text, text: note });
		} else {
			const last = textParts[textParts.length - 1];
			const at = content.lastIndexOf(last);
			content[at] = { ...last, text: `${last.text}\n\n${note}` };
		}
		copy[index] = { ...message, content };
		break;
	}
	return copy;
}

function codingAgentRenderedToolText(messages: Raw.ChatMessage[], toolCallId: string): string | undefined {
	for (const message of messages) {
		if (message.role !== Raw.ChatRole.Tool || !sameCodingAgentToolCallId(message.toolCallId, toolCallId) || !Array.isArray(message.content)) {
			continue;
		}
		const text = message.content
			.filter((part): part is Raw.ChatCompletionContentPartText => part.type === Raw.ChatCompletionContentPartKind.Text)
			.map(part => part.text)
			.join('\n');
		return text;
	}
	return undefined;
}

function codingAgentResultText(result: LanguageModelToolResult2): string {
	return result.content.filter(isCodingAgentTextPart).map(part => part.value).join('\n');
}

/** Replaces the model-facing tool text. Drops prompt-tsx bodies so a later rebuild does not restore them. */
function replaceCodingAgentToolText(result: LanguageModelToolResult2, messages: Raw.ChatMessage[], toolCallId: string, text: string): void {
	const kept = result.content.filter(part => part instanceof LanguageModelDataPart || part instanceof LanguageModelDataPart2);
	result.content = [new LanguageModelTextPart(text), ...kept];
	for (const message of messages) {
		if (message.role !== Raw.ChatRole.Tool || !sameCodingAgentToolCallId(message.toolCallId, toolCallId) || !Array.isArray(message.content)) {
			continue;
		}
		const nonText = message.content.filter(part => part.type !== Raw.ChatCompletionContentPartKind.Text);
		message.content = [{ type: Raw.ChatCompletionContentPartKind.Text, text }, ...nonText];
	}
}

function isCodingAgentTextPart(part: unknown): part is LanguageModelTextPart | LanguageModelTextPart2 {
	return part instanceof LanguageModelTextPart || part instanceof LanguageModelTextPart2;
}

function sameCodingAgentToolCallId(left: string | undefined, right: string): boolean {
	if (!left) {
		return false;
	}
	return left === right || left.split('__vscode-')[0] === right.split('__vscode-')[0];
}

export class EmptyPromptError extends Error {
	constructor() {
		super('Empty prompt');
	}
}

export interface IToolCallSingleResult {
	response: ChatResponse;
	round: IToolCallRound;
	chatResult?: ChatResult; // TODO should just be metadata
	hadIgnoredFiles: boolean;
	lastRequestMessages: Raw.ChatMessage[];
	availableTools: readonly LanguageModelToolInformation[];
}

export interface IToolCallLoopResult extends IToolCallSingleResult {
	toolCallRounds: IToolCallRound[];
	toolCallResults: Record<string, LanguageModelToolResult2>;
}
