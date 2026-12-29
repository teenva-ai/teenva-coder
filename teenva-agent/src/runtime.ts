import * as path from 'node:path';
import { matchingGlobRules } from './context.ts';
import { compactConversation, compactionBudget, contextTokens, parseCompactCommand, type ProviderUsage, serializeSessionLog, sessionLogPath, sessionLogRelative, SMALL_TAIL_TOKENS, TAIL_TOKENS } from './compaction.ts';
import { goalPrompt } from './goals.ts';
import { consultHook } from './hooks.ts';
import { allocateSessionId, claimSession, releaseSession } from './isolation.ts';
import { inspectRepeatedCall, createLoopDetectionState } from './loop-detection.ts';
import { readMemoriesForTask } from './memories.ts';
import { repoIdForWorkspace, syncMemoriesFromRemote } from './memory-sync.ts';
import { terminalNeedsApproval, PlanQualityGate, planWarningNote } from './plan-guard.ts';
import { npxTscBlockReason, onDisk } from './npx-tsc.ts';
import { FixChecks, pickLogFiles } from './fix-checks.ts';
import { DocCheck, type DocFiles } from './doc-check.ts';
import { FinishGuard, withFinalAnswer } from './finish-guard.ts';
import { StaleRenameGuard } from './rename-check.ts';
import { CHECK_TOOL_NAMES, VerificationTracker, canonicalToolName, contentState, designSpecFinishNote, isEditOrCheck, isReadTool, readFileStates, sessionReadLedger, verifyNudgeEnabledByEnv } from './verification.ts';
import { appendMetricsLine, buildMetricsFields, roundTimingFields } from './turn-timing.ts';
import { BEST_PRACTICES_TOOL } from './knowledge/protocol.ts';
import { maybeDecisionExemplarBlock } from './knowledge/decision-exemplars.ts';
import { knowledgeStateRelative, KnowledgeSession } from './knowledge/session.ts';
import type { TurnKnowledge } from './knowledge/turn.ts';
import { autoReviewNudge, autoReviewPrompt, autoReviewThreshold, hasReviewFindings, reviewDiffBlock } from './auto-review.ts';
import { SubagentRegistry, type PendingChild, type SubagentProfile } from './subagents.ts';
import { ToolResultCache } from './tool-cache.ts';
import { existsSync } from 'node:fs';
import { ContextUsageTracker, appendContextUsageViaHost, contextUsageEnabled, parseSearchOutputHits } from './code-index/context-usage.ts';
import { codeIndexDbPath, CodeIndexStore } from './code-index/store.ts';
import { detectPlatform, platformNote } from './platform-info.ts';
import { isBrokenReply } from './chat-completions.ts';
import { BROKEN_REPLY_NUDGE, buildSystemPrompt, EMPTY_AGENT_NUDGE, OUTPUT_LIMIT_NUDGE } from './prompt.ts';
import { mergeMcpTools } from './mcp-tools.ts';
import { harnessToolsForMode } from './harness/tool-definitions.ts';
import { RunChanges } from './run-changes.ts';
import { definitionsNamed, toolSwitchOn } from './tool-definitions.ts';
import { classifyTask, promptTrimEnabled, smallTaskToolDrops } from './prompt-trim.ts';
import { findProjectChecks, projectCheckHint, testCommandText, type ProjectChecks } from './project-checks.ts';
import { debugMarkers } from './debug-markers.ts';
import { missingNamesNote } from './missing-names.ts';
import { rememberRefusals } from './refusals.ts';
import { BUG_REPORT_NOTE, FAILED_CHECK_NOTE, ProgressWatch, asksForFix, isBugReport } from './work-habits.ts';
import { ReasoningFlow, type StepReasoning } from './reasoning-flow.ts';
import { isTestPath } from './test-tool.ts';
import { executeTool, skillCatalog, type ToolContext } from './tools.ts';
import { ComponentReuseGuard } from './component-reuse-guard.ts';
import { browserToolEnabled } from './browser-session.ts';
import { beginLessonTurn, reportLessonFollow, type LessonGuard } from './lesson-guard.ts';
import { ModelError, type AgentMode, type Message, type ModelRequest, type RunOptions, type RunResult, type StopReason, type TeenvaHost, type ToolCall, type ToolDefinition, type ToolOutcome } from './types.ts';
import type { SymbolLocations } from './verification.ts';

const OVERFLOW_STOP = 'The last tool result has to be re-read from the history file on disk. The conversation still does not fit.';
const MAX_OUTPUT_NUDGES = 3;
const MAX_MISTAKES = 6;
const MAX_PROVIDER_RETRIES = 3;
const DEFAULT_MAX_TURNS = 40;
const EXPLORE_MAX_TURNS = 8;

const READ_SIDE = ['search', 'read_cached_output', 'ask_user', 'load_skill', 'best_practices', 'git_status', 'diff_stat', 'failing_checks', 'commit_message', 'fetch_url', 'web_search', 'ocr_image', 'transcribe_audio', 'find_components', 'ui_lint', 'browser'];
const PARENT_TOOLS: Record<AgentMode, string[]> = {
	ask: READ_SIDE,
	plan: [...READ_SIDE, 'todo_write', 'present_plan'],
	agent: [...READ_SIDE, 'run_tests', 'git_commit', 'create_pull_request', 'todo_write', 'finish', 'task', 'resume_task', 'interrupt_task', 'apply_task_patch', 'best_of_n', 'speak', 'remember'],
	debug: [...READ_SIDE, 'run_tests', 'git_commit', 'create_pull_request', 'todo_write', 'finish', 'task', 'resume_task', 'interrupt_task', 'apply_task_patch', 'best_of_n', 'speak', 'remember'],
};

/** The loop needs these to work and to end, so a custom agent cannot leave them out. */
const ALWAYS_KEPT_TOOLS = ['finish', 'present_plan', 'submit_review', 'ask_user', 'todo_write', 'load_skill', 'read_cached_output'];

/** The tools a custom agent may use, or undefined when it sets no limit. */
function customToolLimit(agent: RunOptions['customAgent']): ReadonlySet<string> | undefined {
	if (!agent?.tools) {
		return undefined;
	}
	const limit = new Set([...agent.tools, ...ALWAYS_KEPT_TOOLS]);
	if (limit.has('edit')) {
		// An edit is refused until the file was read.
		limit.add('read_files');
	}
	return limit;
}

/** Sub-agents keep the tool limit of the custom agent. Its instructions are for the main run only. */
function forSubagent(agent: RunOptions['customAgent']): RunOptions['customAgent'] {
	return agent?.tools ? { name: agent.name, instructions: '', tools: agent.tools } : undefined;
}

export async function runAgent(options: RunOptions): Promise<RunResult> {
	const sessionId = options.sessionId ?? allocateSessionId();
	const denied = claimSession(options.host.workspaceRoot, sessionId);
	if (denied) {
		return { stopReason: 'error', messages: [...(options.initialMessages ?? [])], stopDetail: denied };
	}
	try {
		const held: { tracker?: VerificationTracker; knowledge?: KnowledgeSession } = {};
		const result = await runAgentHeld(options, sessionId, held);
		// `buildOk` / `buildKind`: did the last build, type check or get_errors pass at the end (8.7.F2). Parent runs only.
		const build = held.tracker && !options.isChild ? buildMetricsFields(held.tracker.lastBuildStatus()) : {};
		const counters = held.knowledge?.ledger.counters;
		const knowledge = held.knowledge && counters
			? { knowledge: { shownRules: held.knowledge.ledger.shownIds().length, checklistShown: counters.checklistShown, attaches: counters.attaches, detectorFindings: counters.detectorFindings, turnBlocks: counters.turnBlocks } }
			: {};
		return { ...result, sessionId, ...build, ...knowledge };
	} finally {
		releaseSession(options.host.workspaceRoot, sessionId);
	}
}

async function runAgentHeld(given: RunOptions, sessionId: string, held: { tracker?: VerificationTracker; knowledge?: KnowledgeSession } = {}): Promise<RunResult> {
	const options: RunOptions = given.approve ? { ...given, approve: rememberRefusals(given.approve) } : given;
	// Declared first: `writeTranscript` (a hoisted function) reads `knowledge` on the early-return paths too.
	let knowledge: KnowledgeSession | undefined;
	let knowledgeReady: Promise<TurnKnowledge | undefined> | undefined;
	let knowledgeSystem = '';
	let knowledgeTask = '';
	const decisionExemplar = !options.isChild && options.userMessage
		? maybeDecisionExemplarBlock(options.userMessage)
		: null;
	const mode = options.mode ?? 'agent';
	const profile = options.agentProfile ?? 'parent';
	const messages: Message[] = [...(options.initialMessages ?? [])];
	const transcript: Message[] = [...messages];
	const logId = options.sessionLogId ?? sessionId;
	const historyPath = sessionLogRelative(logId);
	let workspaceNow: string | undefined;
	let childLogs = 0;
	const push = (message: Message) => {
		messages.push(message);
		transcript.push(message);
	};
	let fixChecks: FixChecks | undefined;
	const docCheck = new DocCheck();
	const docFiles: DocFiles = {
		topFiles: async () => (await (options.host.listPaths?.() ?? options.host.listFiles().then(files => files.map(file => file.path)))).filter(file => !file.includes('/')),
		read: file => options.host.readFile(file),
	};
	if (options.userMessage !== undefined) {
		const literal = literalShellCommand(options.userMessage);
		if (literal && profile === 'parent') {
			push({ role: 'user', content: options.userMessage });
			if (terminalNeedsApproval(literal) || await npxTscBlockReason(literal, options.host.workspaceRoot, file => onDisk(options.host, file))) {
				const allowed = options.approve ? await options.approve(`run ${literal}`) : false;
				if (!allowed) {
					push({ role: 'tool', name: 'run_terminal', content: 'run_terminal was not approved' });
					await writeTranscript();
					return { stopReason: 'finish', messages, finalText: 'run_terminal was not approved' };
				}
			}
			const shellHook = await consultHook(
				options.hook,
				{ event: 'tool_call', tool: 'run_terminal', command: literal },
				(options.requiredHookTools ?? []).includes('run_terminal'),
			);
			if (!shellHook.proceed) {
				const note = shellHook.note || 'run_terminal was blocked by a hook';
				push({ role: 'tool', name: 'run_terminal', content: note });
				await writeTranscript();
				return { stopReason: 'finish', messages, finalText: note };
			}
			const result = await options.host.runCommand(literal, options.host.workspaceRoot);
			push({ role: 'tool', name: 'run_terminal', content: `$ ${literal}\nexit ${result.exitCode}\n${result.output}` });
			await writeTranscript();
			return {
				stopReason: 'finish',
				messages,
				finalText: result.output,
			};
		}
		if (profile === 'parent' && mode === 'agent' && !options.isChild && options.guards?.workHabits !== false) {
			fixChecks = new FixChecks(options.userMessage);
		}
		const reported = fixChecks !== undefined && isBugReport(options.userMessage);
		push({
			role: 'user',
			content: reported ? `${options.userMessage}\n\n${BUG_REPORT_NOTE}` : options.userMessage,
			...(options.userImages?.length ? { images: options.userImages } : {}),
		});
	}

	const cache = options.toolResultCache ?? new ToolResultCache();
	const filesAtStart = new Set(await options.host.listPaths?.() ?? (await options.host.listFiles()).map(file => file.path));
	const logNote = fixChecks?.wantsLogs
		? fixChecks.startNote(await pickLogFiles(
			[...filesAtStart].map(file => path.relative(options.host.workspaceRoot, file).split(path.sep).join('/')),
			file => options.host.readFile(path.resolve(options.host.workspaceRoot, file)),
		))
		: undefined;
	const asked = messages[messages.length - 1];
	if (logNote && asked?.role === 'user') {
		asked.content = `${asked.content}\n\n${logNote}`;
	}
	if (options.userMessage && asked?.role === 'user' && profile === 'parent' && mode !== 'ask' && !options.isChild && options.guards?.workHabits !== false) {
		const missing = await missingNamesNote(options.userMessage, query => options.host.search({ query }));
		if (missing) {
			asked.content = `${asked.content}\n\n${missing}`;
		}
	}
	const debugAtStart = mode === 'debug' ? debugMarkers(await options.host.listFiles()) : undefined;
	const filesWritten = new Set<string>();
	const todos: ToolContext['todos'] = [];
	let checkpointId: string | undefined;
	/** The provider's prompt token count for the last request, so compaction does not rely on the character estimate. */
	let providerUsage: ProviderUsage | undefined;
	let previousFetchEnd: number | undefined;
	let checkpointed = false;
	const loop = createLoopDetectionState();
	const reasoningFlow = options.reasoning === 'flow' && mode === 'agent' && !options.isChild ? new ReasoningFlow() : undefined;
	let nudged = false;
	let stepReasoning: StepReasoning;
	// Engineering gates that do not depend on the model being good: read before edit, verify before finish,
	// state requirements, review a large change, and repair a thin plan. They are the same logic the editor loop uses.
	const guardOptions = options.guards ?? {};
	const guarded = profile === 'parent' && (mode === 'agent' || mode === 'debug');
	const tracker = new VerificationTracker({
		readBeforeEdit: guardOptions.readBeforeEdit,
		referencesBeforeChange: guardOptions.referencesBeforeChange,
		staleRenames: guardOptions.staleRenames,
		readTool: options.harnessTools ? 'read_files' : 'the file read tool',
		lookupTool: 'search',
		symbolLocations: symbolLocationsForRoot(options.host.workspaceRoot),
		root: options.host.workspaceRoot,
		// Only a resumed session can have earlier reads. A child run has its own conversation.
		reads: options.sessionId && !options.isChild ? sessionReadLedger(`${options.host.workspaceRoot}\n${options.sessionId}`) : undefined,
	});
	tracker.noteHistory(toolResultIds(messages));
	const fileStates = (files: readonly string[]) => readFileStates(files, async file => contentState(await options.host.readFile(path.resolve(options.host.workspaceRoot, file))));
	held.tracker = tracker;
	const progress = guarded && !options.isChild && guardOptions.workHabits !== false ? new ProgressWatch() : undefined;
	let projectChecks: { key: string; checks: ProjectChecks } | undefined;
	const staleGuard = new StaleRenameGuard();
	const runChanges = new RunChanges(options.host);
	/** Set when the model was already asked about a stale name, so the finish goes through with this note. */
	let staleWarning: string | undefined;
	// The review step is split out of the main guard so the automatic review (6.12.F3) can run before the checklist nudge.
	const finishGuard = new FinishGuard({ verify: guardOptions.verify ?? verifyNudgeEnabledByEnv(), requirements: guardOptions.requirements, review: false });
	const reviewGuard = new FinishGuard({ verify: false, requirements: false, quality: false, review: guardOptions.review });
	const autoReviewLimit = autoReviewThreshold(guardOptions.autoReviewFiles);
	let autoReviewRan = false;
	/** The edit state a review (by the model or automatic) already covered. */
	let reviewedSignature: string | undefined;
	const planGate = profile === 'parent' && mode === 'plan' && guardOptions.planQuality !== false ? new PlanQualityGate() : undefined;
	const assistantTexts: string[] = [];
	const lessonGuard: LessonGuard = beginLessonTurn();
	/** Share of retrieved files the run later read, edited or cited (code-index/context-usage.ts). Parent runs only. */
	const contextUsage = !options.isChild && contextUsageEnabled() ? new ContextUsageTracker({ workspaceRoot: options.host.workspaceRoot }) : undefined;
	let toolNames: string[] = [];
	let mistakes = 0;
	let outputNudges = 0;
	let emptyNudges = 0;
	const maxTurns = options.maxTurns ?? (profile === 'explore' ? EXPLORE_MAX_TURNS : DEFAULT_MAX_TURNS);
	const subagentModels = options.subagentModels ?? [options.profile.id];
	const subagents = options.subagents ?? new SubagentRegistry();
	const pendingChildren: PendingChild[] = [];

	const ensureCheckpoint = async () => {
		if (checkpointed) {
			return;
		}
		checkpointId = await options.host.checkpoint();
		checkpointed = true;
	};

	const runChild = async (input: { profile: SubagentProfile; prompt: string; modelId?: string; resume?: Message[]; recordId: string; host?: TeenvaHost }) => {
		const record = subagents.get(input.recordId);
		if (input.profile === 'edit' && !input.host) {
			return 'edit subagents run only in a worktree checkout';
		}
		const start = await consultHook(options.hook, { event: 'subagentStart', tool: input.profile }, false);
		if (!start.proceed) {
			return start.note || 'subagent blocked by a hook';
		}
		const childPrompt = start.note ? `${start.note}\n\n${input.prompt}` : input.prompt;
		const prior = input.resume ?? [];
		try {
		if (record) {
			record.running = true;
		}
		const child = await runAgent({
			...options,
			customAgent: forSubagent(options.customAgent),
			sessionId,
			sessionLogId: `${sessionId}-child-${++childLogs}`,
			steer: undefined,
			toolResultCache: cache,
			subagents,
			mode: input.profile === 'edit' ? 'agent' : 'ask',
			userMessage: undefined,
			initialMessages: [...prior, { role: 'user', content: childPrompt }],
			agentProfile: input.profile,
			isChild: true,
			aborted: () => record?.aborted === true,
			maxTurns: input.profile === 'explore' ? EXPLORE_MAX_TURNS : input.profile === 'edit' ? 24 : 12,
			// An edit subagent works on its own checkout: its host is the worktree, and the parent's index and goal do not apply.
			...(input.profile === 'edit' && input.host
				? { host: input.host, harnessTools: true, searchIndex: undefined, goal: undefined, aborted: () => record?.aborted === true || options.aborted?.() === true }
				: {}),
			profile: {
				...options.profile,
				id: input.modelId ?? (input.profile === 'explore' && options.exploreModelId ? options.exploreModelId : options.profile.id),
			},
		});
		if (record) {
			record.messages = child.messages;
			record.done = Promise.resolve(child);
		}
		return child.finalText ?? child.stopDetail ?? child.stopReason;
		} finally {
			if (record) {
				record.running = false;
			}
			await consultHook(options.hook, { event: 'subagentStop', tool: input.profile }, false);
		}
	};

	/** What changed in this run. Git is asked only when a file changed without an edit tool, for example by a command. */
	const changesForReview = async (): Promise<string | undefined> => {
		const own = await runChanges.diff();
		return runChanges.covers(tracker.changedFiles) ? own : await gitDiff(options.host) ?? own;
	};

	/** A review that the model asks for gets the changes of this run too. */
	const runRequestedChild: typeof runChild = async input => {
		if (!isReviewProfileName(input.profile) || input.resume || runChanges.files.length === 0) {
			return runChild(input);
		}
		const diff = await changesForReview();
		return runChild(diff ? { ...input, prompt: `${input.prompt}\n\n${reviewDiffBlock(diff)}` } : input);
	};

	const runAttempt = async (host: TeenvaHost, prompt: string) => {
		const child = await runAgent({
			...options,
			customAgent: forSubagent(options.customAgent),
			host,
			sessionId: allocateSessionId(),
			steer: undefined,
			userMessage: prompt,
			initialMessages: undefined,
			isChild: true,
			agentProfile: 'parent',
			mode: 'agent',
			maxTurns: 6,
		});
		return `${host.workspaceRoot}\n${child.finalText ?? child.stopDetail ?? child.stopReason}`;
	};

	// Every mode may suggest a command, and agent and debug run them, so all of them get the note.
	const platformInfo = options.platform ?? options.host.platform ?? detectPlatform();
	const extraRoots = options.host.extraRoots ?? [];
	const platformNoteText = platformNote(platformInfo) + (extraRoots.length > 0 ? `\nThe user also lets you read and change files in: ${extraRoots.join(', ')}. Use the absolute path there.` : '');

	const toolLimit = customToolLimit(options.customAgent);
	const mcpToolNames = new Set<string>();
	const ctx: ToolContext = {
		host: options.host,
		mode,
		vision: options.profile.vision,
		skills: options.skills ?? [],
		invokedSkills: new Set(options.invokedSkills ?? []),
		filesWritten,
		debugAtStart,
		earlierMessages: options.initialMessages,
		filesAtStart,
		ignoreLints: options.ignoreLints ?? false,
		todos,
		subagentModels,
		subagents,
		pendingChildren,
		runChild: runRequestedChild,
		runAttempt,
		ensureCheckpoint,
		approve: options.approve,
		askUser: options.askUser,
		cache,
		hook: options.hook,
		goal: options.goal,
		searchIndex: options.searchIndex,
		remote: options.remote,
		mcpToolNames,
		harnessTools: options.harnessTools,
		reviewer: isReviewProfileName(profile),
		componentReuse: new ComponentReuseGuard(),
	};

	// Teenva knowledge (protocol, digest, per-turn rules, glob attach, detectors, finish advice). Parent and review/security runs only;
	// absent when injection is off or no service is registered, and then nothing below changes the run.
	knowledge = openKnowledgeSession();
	held.knowledge = knowledge;
	knowledgeReady = knowledge ? prepareKnowledge(knowledge) : undefined;

	let started = false;
	try {
		if (!options.isChild) {
			const start = await consultHook(options.hook, { event: 'agent_start' }, false);
			if (!start.proceed) {
				return stopped('error', messages, checkpointId, start.note || 'agent_start blocked the run');
			}
			started = true;
			if (options.userMessage !== undefined) {
				const submitted = await consultHook(options.hook, { event: 'prompt_submit' }, false);
				if (!submitted.proceed) {
					return stopped('error', messages, checkpointId, submitted.note || 'prompt_submit blocked the run');
				}
				if (submitted.note) {
					const last = messages[messages.length - 1];
					if (last && last.role === 'user') {
						last.content = `${last.content}\n\n${submitted.note}`;
					}
				}
			}
		}

	for (let turn = 0; turn < maxTurns; turn++) {
		if (options.aborted?.()) {
			return stopped('aborted', messages, checkpointId, 'Interrupted.');
		}
		const roundStart = Date.now();
		if (!options.isChild) {
			try {
				await syncMemoriesFromRemote(options.host, options.remote, repoIdForWorkspace(options.host.workspaceRoot));
			} catch {
				// Offline: keep using the local cache.
			}
		}
		const memories = await readMemoriesForTask(options.host, options.isChild ? undefined : options.userMessage);
		const tools = withoutSmallTaskTools(
			await toolsForTurn(options.host, mode, profile, mcpToolNames, options.harnessTools === true, toolLimit),
			options,
			mode,
			profile,
			messages,
		);
		toolNames = tools.map(tool => tool.name);
		await refreshKnowledge();
		let system = buildSystemPrompt(promptFields(memories));
		const manual = turn === 0 && !options.isChild ? parseCompactCommand(options.userMessage ?? '') : undefined;
		if (contextTokens(messages, system, providerUsage) > compactionBudget(options.profile.maxInputTokens) || manual) {
			await consultHook(options.hook, { event: 'pre_compact' }, false);
			await compactNow(manual?.fold ? 0 : TAIL_TOKENS, manual?.focus);
			system = buildSystemPrompt(promptFields(memories));
		}

		let response;
		let retries = 0;
		let brokenReply = false;
		let overflowAttempts = 0;
		let turnTiming: ReturnType<typeof roundTimingFields> | undefined;
		const turnToolCounts: Record<string, number> = {};
		stepReasoning = options.reasoning === 'on' || options.reasoning === 'off'
			? options.reasoning
			: reasoningFlow?.next({ prompt: options.userMessage ?? '', modeName: mode, nudged, tracker });
		nudged = false;
		for (;;) {
			const abort = new AbortController();
			const watch = setInterval(() => {
				if (options.aborted?.()) {
					abort.abort();
				}
			}, 250);
			const fetchStart = Date.now();
			let firstTokenAt: number | undefined;
			const request: ModelRequest = {
				system,
				// Only for the retry. It does not stay in the conversation.
				messages: brokenReply ? [...messages, { role: 'user', content: BROKEN_REPLY_NUDGE }] : [...messages],
				tools,
				modelId: options.profile.id,
				profile,
				signal: abort.signal,
				onTextDelta: delta => {
					firstTokenAt ??= Date.now();
					options.onAssistantDelta?.(delta);
				},
				platform: platformInfo,
				...(stepReasoning ? { reasoning: stepReasoning } : {}),
			};
			try {
				response = await options.model.complete(request);
				if (response.lessons?.length) {
					lessonGuard.setLessons(response.lessons);
				}
				const fetchEnd = Date.now();
				turnTiming = roundTimingFields({
					roundStart,
					fetchStart,
					firstTokenAt,
					fetchEnd,
					previousFetchEnd,
					usage: {
						prompt_tokens: response.inputTokens,
						completion_tokens: response.completionTokens,
						prompt_tokens_details: response.cachedTokens !== undefined ? { cached_tokens: response.cachedTokens } : undefined,
					},
				});
				previousFetchEnd = fetchEnd;
				providerUsage = response.inputTokens && response.inputTokens > 0 ? { tokens: response.inputTokens, messageCount: messages.length } : undefined;
				break;
			} catch (error) {
				if (options.aborted?.() || (error instanceof ModelError && error.message === 'The request was cancelled')) {
					return stopped('aborted', messages, checkpointId, 'Interrupted.');
				}
				if (!(error instanceof ModelError)) {
					return stopped('error', messages, checkpointId, error instanceof Error ? error.message : String(error));
				}
				if (error.kind === 'auth') {
					return stopped('auth', messages, checkpointId, error.message);
				}
				if (error.kind === 'filtered') {
					return stopped('filtered', messages, checkpointId, error.message);
				}
				if (error.kind === 'overflow') {
					overflowAttempts++;
					if (overflowAttempts > 2) {
						return stopped('error', messages, checkpointId, OVERFLOW_STOP);
					}
					await consultHook(options.hook, { event: 'pre_compact' }, false);
					const tails = overflowAttempts === 1 ? [TAIL_TOKENS, SMALL_TAIL_TOKENS, 0] : [SMALL_TAIL_TOKENS, 0];
					let changed = false;
					for (const tail of tails) {
						changed = await compactNow(tail);
						if (changed) {
							break;
						}
					}
					if (!changed) {
						return stopped('error', messages, checkpointId, OVERFLOW_STOP);
					}
					system = buildSystemPrompt(promptFields(memories));
					continue;
				}
				if (error.kind === 'retryable' && retries < MAX_PROVIDER_RETRIES) {
					retries++;
					brokenReply = isBrokenReply(error);
					await (options.backoff ?? defaultBackoff)(retries, error.retryAfter);
					continue;
				}
				return stopped('error', messages, checkpointId, error.message);
			} finally {
				clearInterval(watch);
			}
		}

		if (options.aborted?.()) {
			return stopped('aborted', messages, checkpointId, 'Interrupted.');
		}

		const toolCalls = response.toolCalls ?? [];
		const replay = options.replayReasoning && response.reasoning ? { reasoning: response.reasoning } : {};
		if (response.hitOutputLimit && toolCalls.length === 0) {
			outputNudges++;
			if (outputNudges > MAX_OUTPUT_NUDGES) {
				await recordTurnMetrics({ turn, stopReason: 'output_limit', retryClass: 'output_nudge', timing: turnTiming });
				return stopped('output_limit', messages, checkpointId, 'The model hit its output limit 3 times in a row.');
			}
			noteAssistant(response.text);
			push({ role: 'assistant', content: response.text ?? '', ...replay });
			push({ role: 'user', content: OUTPUT_LIMIT_NUDGE });
			await recordTurnMetrics({ turn, retryClass: 'output_nudge', timing: turnTiming });
			continue;
		}
		outputNudges = 0;

		if (toolCalls.length === 0) {
			const text = response.text ?? '';
			noteAssistant(text);
			push({ role: 'assistant', content: text, ...replay });
			const steered = options.steer?.drain();
			if (steered) {
				push({ role: 'user', content: steered });
				await recordTurnMetrics({ turn, timing: turnTiming });
				continue;
			}
			const finishNudge = guarded ? await nextFinishNudge(text) : undefined;
			if (!finishNudge && lessonGuard.active) {
				const done = await lessonGuard.finish(undefined, tracker.changedFiles.join('\n'), options.userMessage ?? '');
				await reportLessonFollow(options.remote, done.verdicts);
			}
			if (!guarded) {
				const done = await lessonGuard.finish(undefined, tracker.changedFiles.join('\n'), options.userMessage ?? '');
				if (done.refusal) {
					push({ role: 'user', content: done.refusal });
					continue;
				}
			}
			if (lessonGuard.stopReason) {
				await recordTurnMetrics({ turn, stopReason: 'error', timing: turnTiming });
				return stopped('error', messages, checkpointId, lessonGuard.stopReason);
			}
			if (finishNudge) {
				const designImages = tracker.takeDesignSpecImages();
				nudged = true;
				push({ role: 'user', content: finishNudge, ...(designImages ? { images: designImages } : {}) });
				await recordTurnMetrics({ turn, retryClass: 'verify_nudge', timing: turnTiming });
				continue;
			}
			if (!lessonGuard.shouldEndTurn && (mode === 'agent' || mode === 'debug') && profile === 'parent' && emptyNudges < 1) {
				emptyNudges++;
				push({ role: 'user', content: EMPTY_AGENT_NUDGE });
				await recordTurnMetrics({ turn, retryClass: 'empty_nudge', timing: turnTiming });
				continue;
			}
			await recordTurnMetrics({ turn, stopReason: 'model_stop', timing: turnTiming });
			return { stopReason: 'model_stop', messages, finalText: text, checkpointId };
		}

		noteAssistant(response.text);
		push({
			role: 'assistant',
			content: response.text ?? '',
			toolCalls,
			...replay,
		});

		let blockCounted = false;
		for (const call of toolCalls) {
			const verdict = inspectRepeatedCall(loop, call.name, call.input);
			if (verdict === 'hard') {
				return stopped('loop_detected', messages, checkpointId, `Stopped after 5 identical ${call.name} calls.`);
			}
			const subject = hookSubject(call);
			const required = (options.requiredHookTools ?? []).includes(call.name);
			const decision = await consultHook(options.hook, {
				event: 'tool_call',
				tool: call.name,
				input: call.input,
				command: subject.command,
				path: subject.path,
			}, required);
			turnToolCounts[call.name] = (turnToolCounts[call.name] ?? 0) + 1;
			options.onTool?.({ id: call.id, name: call.name, input: call.input, phase: 'start' });
			let outcome: ToolOutcome;
			let blocked = false;
			if (!decision.proceed) {
				outcome = { success: false, output: decision.note || `${call.name} was blocked by a hook` };
			} else if (toolLimit && !toolLimit.has(call.name)) {
				outcome = { success: false, output: `${call.name} is not available: the custom agent ${options.customAgent?.name} does not list this tool. Use one of the offered tools.` };
			} else {
				const offered = toolNames.includes(call.name);
				const tracked = guarded && offered ? tracker.trackedFiles(call.name, call.input) : [];
				const statesBefore = await fileStates(tracked);
				const lessonBlock = guarded ? lessonGuard.beforeTool({ name: call.name, input: call.input }) : undefined;
				if (lessonBlock?.cleanStop) {
					await recordTurnMetrics({ turn, stopReason: 'model_stop', toolCounts: turnToolCounts, timing: turnTiming });
					return { stopReason: 'model_stop', messages, finalText: assistantTexts.at(-1) ?? lessonBlock.message, checkpointId };
				}
				const blockedBy = lessonBlock?.message ?? (guarded && offered ? tracker.beforeTool(call.name, call.input, statesBefore) : undefined);
				const planVerdict = planGate && call.name === 'present_plan' ? planGate.review(planText(call.input)) : undefined;
				if (blockedBy) {
					blocked = true;
					outcome = { success: false, output: blockedBy };
				} else if (planVerdict && !planVerdict.accept) {
					outcome = { success: false, output: planVerdict.message ?? 'present_plan was not accepted' };
				} else {
					if (!isReadTool(call.name)) {
						await runChanges.remember(tracked);
					}
					outcome = await executeTool(call.name, call.input, { ...ctx, toolCallId: call.id });
					if (guarded) {
						lessonGuard.afterTool({ name: call.name, input: call.input }, !outcome.success);
					}
					if (guarded && offered) {
						tracker.afterTool(call.name, call.input, outcome.output, !outcome.success, {
							callId: call.id,
							states: isReadTool(call.name) ? statesBefore : await fileStates(tracked),
						});
						if (outcome.success) {
							fixChecks?.noteTool(call.input, outcome.output);
						}
						if (call.name === 'task' && outcome.success && isReviewProfile(call.input)) {
							reviewedSignature = editSignature();
						}
						const renameNote = outcome.success ? tracker.takeRenameHint() : undefined;
						if (renameNote) {
							outcome = { ...outcome, output: `${outcome.output}\n${renameNote}` };
						}
					}
					const planWarnings = planVerdict?.warnings ?? [];
					if (planWarnings.length > 0 && outcome.success) {
						outcome = { ...outcome, output: `${outcome.output}${planWarningNote(planWarnings)}` };
					}
					if (guarded && call.name === 'finish' && outcome.success && outcome.endRun) {
						const refusal = await nextFinishNudge(String((call.input as Record<string, unknown> | undefined)?.summary ?? ''));
						// Advice only: the checklist is for the model, so it rides on a refusal that happens anyway. The user only gets the open findings.
						const advice = refusal ? knowledge?.finishChecklist({ changedFiles: tracker.changedFiles }) : knowledge?.openFindings();
						if (refusal) {
							const designImages = tracker.takeDesignSpecImages();
							outcome = {
								success: false,
								output: `finish refused: ${refusal}${advice ? `\n\n${advice}` : ''}`,
								...(designImages ? { images: designImages } : {}),
							};
						} else {
							if (staleWarning) {
								outcome = { ...outcome, output: `${outcome.output}\nWarning: ${staleWarning}` };
							}
							if (advice) {
								outcome = { ...outcome, output: `${outcome.output}\n\n${advice}` };
							}
						}
					}
				}
				if (decision.note) {
					outcome = { ...outcome, output: `${decision.note}\n${outcome.output}` };
				}
				const after = await consultHook(options.hook, {
					event: 'tool_result',
					tool: call.name,
					input: call.input,
					command: subject.command,
					path: subject.path,
				}, false);
				if (after.note) {
					outcome = { ...outcome, output: `${outcome.output}\n${after.note}` };
				}
			}
			let output = cache.preview(call.id, outcome.output);
			output += matchingGlobRules(outcome.paths ?? [], options.globRules ?? [], options.host.workspaceRoot);
			if (knowledge) {
				output += await knowledge.afterTool({
					toolName: call.name,
					paths: outcome.paths ?? [],
					failed: !outcome.success,
					output: outcome.output,
					readText: rel => options.host.readFile(path.join(options.host.workspaceRoot, rel)),
				});
			}
			if (verdict === 'soft') {
				output += `\nWarning: ${call.name} was just called with the same arguments 3 times. Try a different approach.`;
			}
			if (contextUsage && outcome.success) {
				if (call.name === 'search') {
					const searchHits = parseSearchOutputHits(outcome.output);
					if (searchHits.length > 0) {
						contextUsage.recordRetrieval({ queryId: `search:${call.id}`, query: String((call.input as Record<string, unknown> | undefined)?.query ?? ''), hits: searchHits });
					}
				} else {
					contextUsage.recordToolCall(call.name, call.input);
					if (call.name === 'finish') {
						contextUsage.recordFinalText(String((call.input as Record<string, unknown> | undefined)?.summary ?? ''));
					}
				}
			}
			if (progress) {
				const edited = outcome.success && !isReadTool(call.name) && tracker.trackedFiles(call.name, call.input).length > 0;
				const note = tracker.takeFirstFailure() ? FAILED_CHECK_NOTE : progress.note(call.name, outcome.output, edited);
				output += note ? `\n${note}` : '';
			}
			options.onTool?.({ id: call.id, name: call.name, input: call.input, phase: 'end', success: outcome.success, output });
			push({
				role: 'tool',
				name: call.name,
				toolCallId: call.id,
				content: output,
				...(outcome.images && outcome.images.length > 0 ? { images: outcome.images } : {}),
			});
			reasoningFlow?.noteTool(isEditOrCheck(call.name, call.input), !outcome.success);
			if (outcome.success) {
				mistakes = 0;
			} else if (blocked && blockCounted) {
				// The model sent these calls before it saw the first block, so together they are one mistake.
			} else {
				blockCounted ||= blocked;
				mistakes++;
				if (mistakes >= MAX_MISTAKES) {
					return stopped('mistake_limit', messages, checkpointId, `${MAX_MISTAKES} tool calls failed in a row.`);
				}
			}
			if (outcome.endRun && outcome.success && (call.name === 'finish' || call.name === 'present_plan' || call.name === 'submit_review')) {
				const reason: StopReason = call.name === 'present_plan' ? 'plan' : 'finish';
				await recordTurnMetrics({ turn, stopReason: reason, toolCounts: turnToolCounts, timing: turnTiming });
				return { stopReason: reason, messages, finalText: outcome.output, checkpointId };
			}
		}
		await recordTurnMetrics({ turn, toolCounts: turnToolCounts, timing: turnTiming });
		for (const child of pendingChildren.splice(0)) {
			const promise = runRequestedChild({
				profile: child.record.profile,
				prompt: child.prompt,
				modelId: child.modelId,
				resume: child.resume,
				recordId: child.record.id,
			});
			child.record.done = promise.then(text => ({
				stopReason: child.record.aborted ? 'aborted' : 'model_stop',
				messages: child.record.messages,
				finalText: text,
			}));
		}
		const steered = options.steer?.drain();
		if (steered) {
			push({ role: 'user', content: steered });
		}
	}

	return stopped('max_turns', messages, checkpointId, `Stopped after ${maxTurns} turns.`);
	} finally {
		if (started) {
			await consultHook(options.hook, { event: 'agent_end' }, false);
		}
		await writeTranscript();
		if (contextUsage && contextUsage.retrievalCount > 0) {
			contextUsage.recordFinalText(assistantTexts[assistantTexts.length - 1]);
			await appendContextUsageViaHost(options.host, contextUsage.toRecord({ sessionId }));
		}
	}

	function promptFields(memories: string | undefined) {
		return {
			platformNote: platformNoteText,
			customAgent: options.customAgent,
			maxOutputTokens: options.profile.maxOutputTokens,
			rules: options.rules ?? [],
			repoMap: options.repoMap,
			skillCatalog: skillCatalog(options.skills ?? []),
			goal: options.goal ? goalPrompt(options.goal) : undefined,
			profile,
			memories,
			workspaceNow,
			knowledge: knowledgeSystem || undefined,
			taskKnowledge: [decisionExemplar, knowledgeTask].filter(Boolean).join('\n\n') || undefined,
			// Sub-agents and resumed runs have no fresh user message, so they get the full prompt.
			trim: options.isChild || options.userMessage === undefined
				? undefined
				: {
					query: options.userMessage,
					historyLength: Math.max(0, messages.filter(message => message.role === 'user').length - 1),
					modeName: mode,
				},
		};
	}

	async function compactNow(tailTokens: number, focus?: string): Promise<boolean> {
		await writeTranscript();
		const next = await compactConversation({
			model: options.model,
			messages,
			tailTokens,
			focus,
			modelId: options.profile.id,
			historyPath,
		});
		if (!next) {
			return false;
		}
		workspaceNow = await workspaceFacts();
		const before = toolResultIds(messages);
		messages.splice(0, messages.length, ...next);
		tracker.noteHistory(toolResultIds(messages), before);
		providerUsage = undefined;
		return true;
	}

	async function workspaceFacts(): Promise<string> {
		const todoLines = todos.length === 0
			? '(none)'
			: todos.map(todo => `- ${todo.status} ${todo.id}: ${todo.content}`).join('\n');
		const written = [...filesWritten].slice(-8);
		const fileLines = written.length === 0 ? '(none)' : written.map(file => `- ${file}`).join('\n');
		let git = '(unavailable)';
		try {
			const status = await options.host.runCommand('git status --short && git diff --stat', options.host.workspaceRoot);
			git = (status.output.trim() || '(clean)').slice(0, 2000);
		} catch {
			git = '(unavailable)';
		}
		return `Todos:\n${todoLines}\n\nGit status:\n${git}\n\nFiles written this run:\n${fileLines}`;
	}

	async function recordTurnMetrics(input: {
		turn: number;
		stopReason?: string;
		retryClass?: string;
		toolCounts?: Record<string, number>;
		timing?: ReturnType<typeof roundTimingFields>;
	}): Promise<void> {
		if (options.isChild) {
			return;
		}
		await appendMetricsLine(options.host, sessionId, {
			model: options.profile.id,
			turn: input.turn,
			toolCounts: input.toolCounts ?? {},
			...(input.stopReason ? { stopReason: input.stopReason } : {}),
			...(input.retryClass ? { retryClass: input.retryClass } : {}),
			...(input.timing ?? {}),
			...(stepReasoning ? { reasoning: stepReasoning } : {}),
			...(guarded ? buildMetricsFields(tracker.lastBuildStatus()) : {}),
		});
	}

	async function writeTranscript(): Promise<void> {
		if (transcript.length === 0) {
			return;
		}
		try {
			await options.host.writeFile(sessionLogPath(options.host.workspaceRoot, logId), serializeSessionLog(transcript));
		} catch {
			// The history file is a recovery aid. A failed write does not stop the run.
		}
		if (knowledge && knowledge.ledger.shownIds().length + knowledge.ledger.changedFiles().length > 0) {
			try {
				await options.host.writeFile(path.join(options.host.workspaceRoot, knowledgeStateRelative(logId)), JSON.stringify(knowledge));
			} catch {
				// The ledger is kept with the session when it can be; losing it only means a rule may be shown again.
			}
		}
	}

	/** The knowledge session for this run, or undefined when it is off, unavailable or not for this profile. */
	function openKnowledgeSession(): KnowledgeSession | undefined {
		const mode = options.knowledge?.mode ?? 'on';
		const eligible = !options.isChild || profile === 'review' || profile === 'security' || profile === 'ui-consistency';
		if (mode === 'off' || !eligible) {
			return undefined;
		}
		const session = new KnowledgeSession({
			service: options.knowledge?.service,
			mode,
			window: options.profile.maxInputTokens,
			workspaceRoot: options.host.workspaceRoot,
		});
		return session.active ? session : undefined;
	}

	/** Restores the ledger of a resumed session, detects the stack and starts the per-turn query. Never throws. */
	async function prepareKnowledge(session: KnowledgeSession): Promise<TurnKnowledge | undefined> {
		try {
			if (options.sessionId) {
				try {
					session.restore(JSON.parse(await options.host.readFile(path.join(options.host.workspaceRoot, knowledgeStateRelative(logId)))));
				} catch {
					// First run of this session: nothing to restore.
				}
			}
			// The protocol variant depends on whether `best_practices` is offered; the built-in lists answer that before any turn.
			session.setHasTool(toolsFor(mode, profile).some(tool => tool.name === BEST_PRACTICES_TOOL) && toolLimit?.has(BEST_PRACTICES_TOOL) !== false);
			await session.refresh();
			if (profile !== 'parent' || options.isChild || !options.userMessage) {
				return undefined;
			}
			return session.turnKnowledge('run', { task: options.userMessage, modeName: mode });
		} catch {
			return undefined;
		}
	}

	/** Called at the start of every model turn: waits for the prepared session, then refreshes the protocol block and the task block. */
	async function refreshKnowledge(): Promise<void> {
		if (!knowledge || !knowledgeReady) {
			return;
		}
		const handle = await knowledgeReady;
		knowledge.setHasTool(toolNames.includes(BEST_PRACTICES_TOOL));
		await knowledge.refresh();
		knowledgeSystem = knowledge.systemBlock();
		knowledgeTask = handle ? (await knowledge.renderTurn(handle, 0)).text : '';
	}

	/** Verify, then requirements, then review. Each is asked at most once or twice, so nothing can loop. */
	async function nextFinishNudge(finalText: string): Promise<string | undefined> {
		const canCheck = toolNames.some(name => CHECK_TOOL_NAMES.has(canonicalToolName(name)));
		const available = new Set(toolNames.map(name => canonicalToolName(name)));
		const changed = tracker.changedFiles;
		const checks = await checksFor(changed);
		tracker.checkHint = projectCheckHint(checks, available.has('get_errors')) ?? (available.has('get_errors')
			? 'get_errors on those files, or the test or build command'
			: 'the project test, typecheck or build command with run_terminal (for example the tsc, test or lint script)');
		tracker.projectHasChecks = checks.hasManifest;
		const prompt = options.userMessage ?? [...messages].reverse().find(message => message.role === 'user' && !message.content.startsWith('[Session summary'))?.content;
		tracker.requiredTests = profile === 'parent' && mode === 'agent' && prompt && asksForFix(prompt) ? testCommandText(checks) : undefined;
		const input = {
			prompt,
			changedFiles: changed.length,
			changedLines: tracker.changedLines,
			changedPaths: changed,
			assistantTexts,
			todos,
			finalText,
			// Only the backend review reads the diff. The local nudge needs no git call.
			diff: guardOptions.reviewBackend ? () => gitDiff(options.host) : undefined,
			backend: guardOptions.reviewBackend,
			checklist: guardOptions.reviewChecklist,
		};
		// Verify and requirements first, then the automatic review, then the checklist review (not after an automatic one).
		if (lessonGuard.mayStopVerifyNudge) {
			lessonGuard.noteCheck(true);
		} else {
			lessonGuard.noteCheck(tracker.status.checkRan && !tracker.status.lastCheckFailed && !tracker.status.uncheckedEdits);
		}
		try {
			const files = await options.host.listFiles();
			lessonGuard.setTree(files.filter(file => /\.(tsx|jsx|ts|js)$/.test(file.path)).slice(0, 80).map(file => ({ path: file.path, text: file.content })));
		} catch {
			lessonGuard.setTree([]);
		}
		const lessonFinish = await lessonGuard.finish(
			async prompt => {
				const review = await options.model.complete({
					system: 'You judge whether coding lessons were followed. Reply with JSON only.',
					messages: [{ role: 'user', content: prompt }],
					tools: [],
					modelId: options.profile.id,
					profile: 'parent',
					purpose: 'summarize',
				});
				return review.text ?? '';
			},
			changed.join('\n'),
			prompt ?? '',
		);
		if (lessonFinish.stopTurn && !lessonFinish.refusal) {
			return undefined;
		}
		if (lessonFinish.refusal) {
			return lessonFinish.refusal;
		}
		const nudge = lessonGuard.mayStopVerifyNudge ? undefined : await finishGuard.next(tracker, canCheck, input)
			?? fixChecks?.finishNudge(changed, tracker.renames.all, tracker.testsPassed)
			?? (profile === 'parent' && (mode === 'agent' || mode === 'debug') ? await docCheck.finishNudge(tracker.renames.all, changed, docFiles).catch(() => undefined) : undefined)
			?? await designSpecFinishNote({ tracker, host: options.host, remote: options.remote })
			?? await runAutoReview(prompt)
			?? (autoReviewRan || reviewedSignature === editSignature() ? undefined : await reviewGuard.review(input));
		return withFinalAnswer(nudge ?? (tracker.staleRenamesEnabled ? await staleRenameNudge(finalText) : undefined));
	}

	/** Changes to the code files and the number of changed lines, so a review of an older state does not count. */
	function editSignature(): string {
		return `${tracker.changedFiles.join('|')}#${tracker.changedLines}`;
	}

	/**
	 * 6.12.F3: once per run, review the diff with the `review` subagent when more than N code files changed and the
	 * model did not already review this state. Never for child runs, plan or ask mode, or when review is off. A
	 * failing review never blocks the finish.
	 */
	async function runAutoReview(prompt: string | undefined): Promise<string | undefined> {
		if (autoReviewRan || autoReviewLimit <= 0 || options.isChild || !guarded || guardOptions.review === false) {
			return undefined;
		}
		const changed = tracker.changedFiles;
		if (changed.filter(file => !isTestPath(file)).length <= autoReviewLimit || reviewedSignature === editSignature()) {
			return undefined;
		}
		autoReviewRan = true;
		try {
			const diff = await changesForReview();
			const record = subagents.create('review');
			const output = await runChild({ profile: 'review', prompt: autoReviewPrompt({ files: changed, intent: prompt, diff }), recordId: record.id });
			reviewedSignature = editSignature();
			return hasReviewFindings(output) ? autoReviewNudge(changed.length, output) : undefined;
		} catch {
			return undefined;
		}
	}

	/** After a rename: once, list where the old name is still used. The second time the finish goes through with a note. */
	async function staleRenameNudge(finalText: string): Promise<string | undefined> {
		const renames = tracker.renames.renames;
		if (renames.length === 0) {
			return undefined;
		}
		const result = await staleGuard.check({
			renames,
			files: () => options.host.listFiles(),
			root: options.host.workspaceRoot,
			texts: [finalText, ...assistantTexts.slice(-6)],
			edits: tracker.renames.all,
		});
		staleWarning = result.warning;
		return result.nudge;
	}

	/** The project's own check commands for the changed files. Looked up again only when other files changed. */
	async function checksFor(changed: readonly string[]): Promise<ProjectChecks> {
		const root = options.host.workspaceRoot;
		const files = changed.map(file => (path.isAbsolute(file) ? path.relative(root, file) : file).split(path.sep).join('/'));
		const key = files.join('\n');
		if (projectChecks?.key !== key) {
			const read = (file: string) => options.host.readFile(path.join(root, file)).catch(() => undefined);
			projectChecks = { key, checks: await findProjectChecks(files, {
				read,
				exists: async file => await read(file) !== undefined,
				filesIn: async folder => (await options.host.listPaths?.() ?? (await options.host.listFiles()).map(file => file.path))
					.map(file => path.relative(root, file).split(path.sep).join('/'))
					.filter(file => file.startsWith(`${folder}/`)),
			}) };
		}
		return projectChecks.checks;
	}

	function noteAssistant(text: string | undefined) {
		if (text) {
			assistantTexts.push(text);
			lessonGuard.noteAssistant(text);
			options.onAssistantText?.(text);
		}
	}
}

async function toolsForTurn(
	host: RunOptions['host'],
	mode: AgentMode,
	profile: RunOptions['agentProfile'],
	mcpToolNames: Set<string>,
	harness = false,
	limit?: ReadonlySet<string>,
): Promise<ToolDefinition[]> {
	const all = isReviewProfileName(profile)
		? [...toolsFor(mode, profile), ...harnessToolsForMode('ask')]
		: harness && profile !== 'explore' ? [...toolsFor(mode, profile), ...harnessToolsForMode(mode)] : toolsFor(mode, profile);
	const builtin = limit ? all.filter(tool => limit.has(tool.name)) : all;
	let extra: ToolDefinition[] = [];
	try {
		extra = (await host.listMcpTools?.()) ?? [];
	} catch {
		extra = [];
	}
	if (limit) {
		extra = extra.filter(tool => limit.has(tool.name));
	}
	if (profile === 'explore' || isReviewProfileName(profile)) {
		extra = extra.filter(tool => tool.readOnly !== false);
	}
	const merged = mergeMcpTools(builtin, extra);
	mcpToolNames.clear();
	for (const name of merged.mcpNames) {
		mcpToolNames.add(name);
	}
	// The browser tool is offered only when the host wires Playwright and the switch is on.
	if (!host.browser || !browserToolEnabled() || !toolSwitchOn('browser')) {
		return merged.tools.filter(tool => tool.name !== 'browser');
	}
	return merged.tools;
}

/**
 * A narrow request from the user (same test as the prompt trim) leaves out the sub-agent, pull request,
 * web, media and speech schemas. Not for sub-agents, resumed runs, other profiles or when the trim is off.
 */
function withoutSmallTaskTools(
	tools: ToolDefinition[],
	options: RunOptions,
	mode: AgentMode,
	profile: RunOptions['agentProfile'],
	messages: ReadonlyArray<{ role: string }>,
): ToolDefinition[] {
	// The user picked the tools of a custom agent by name, so they stay.
	if (options.isChild || options.userMessage === undefined || profile !== 'parent' || options.customAgent?.tools || !promptTrimEnabled()) {
		return tools;
	}
	const size = classifyTask({
		query: options.userMessage,
		historyLength: Math.max(0, messages.filter(message => message.role === 'user').length - 1),
		modeName: mode,
	}).size;
	const drops = smallTaskToolDrops(size, options.userMessage);
	return drops.size === 0 ? tools : tools.filter(tool => !drops.has(tool.name));
}

function toolsFor(mode: AgentMode, profile: RunOptions['agentProfile']): ToolDefinition[] {
	if (profile === 'explore') {
		return definitionsNamed(['search', 'read_cached_output', 'git_status', 'diff_stat', 'failing_checks']);
	}
	if (isReviewProfileName(profile)) {
		return definitionsNamed(['search', 'read_cached_output', 'submit_review']);
	}
	if (profile === 'edit') {
		return definitionsNamed(['search', 'read_cached_output', 'git_status', 'diff_stat', 'todo_write', 'finish']);
	}
	return definitionsNamed(PARENT_TOOLS[mode]);
}

/** Ids of the tool results in these messages. */
function toolResultIds(messages: readonly Message[]): string[] {
	return messages.flatMap(message => message.role === 'tool' && message.toolCallId ? [message.toolCallId] : []);
}

function isReviewProfile(input: unknown): boolean {
	const profile = input && typeof input === 'object' ? (input as Record<string, unknown>).profile : undefined;
	return isReviewProfileName(profile);
}

function isReviewProfileName(profile: unknown): boolean {
	return profile === 'review' || profile === 'security' || profile === 'ui-consistency';
}

function planText(input: unknown): string {
	return input && typeof input === 'object' ? String((input as Record<string, unknown>).plan ?? '') : '';
}

/** The working-tree diff from git, or undefined. Any failure makes the review fall back to the checklist. */
async function gitDiff(host: TeenvaHost): Promise<string | undefined> {
	try {
		const diff = await host.runCommand('git diff HEAD', host.workspaceRoot);
		return diff.exitCode === 0 && diff.output.trim() ? diff.output : undefined;
	} catch {
		return undefined;
	}
}

function hookSubject(call: ToolCall): { command?: string; path?: string } {
	if (!call.input || typeof call.input !== 'object') {
		return {};
	}
	const record = Object.fromEntries(Object.entries(call.input));
	const command = typeof record.command === 'string' ? record.command : undefined;
	const filePath = typeof record.path === 'string' ? record.path : undefined;
	return { command, path: filePath };
}

function literalShellCommand(message: string): string | undefined {
	if (!message.startsWith('/shell')) {
		return undefined;
	}
	const command = message.slice('/shell'.length).trim();
	return command.length > 0 ? command : undefined;
}

function stopped(stopReason: StopReason, messages: Message[], checkpointId: string | undefined, stopDetail: string): RunResult {
	return { stopReason, stopDetail, messages, checkpointId };
}

/**
 * Exponential backoff with jitter. Honours `Retry-After` (seconds or HTTP-date) when the provider sent one.
 * Cap 15 s. Used for retryable model errors (P0-C.9.F2).
 */
export async function defaultBackoff(attempt: number, retryAfterHeader?: string): Promise<void> {
	const fromHeader = retryAfterMs(retryAfterHeader);
	const base = fromHeader ?? Math.min(1000 * 2 ** Math.max(0, attempt - 1), 15_000);
	const jitter = Math.floor(Math.random() * Math.min(250, Math.max(50, base * 0.2)));
	await new Promise(resolve => setTimeout(resolve, Math.min(base + jitter, 15_000)));
}

/** Parse a `Retry-After` header value into milliseconds. */
export function retryAfterMs(header: string | undefined): number | undefined {
	if (!header) {
		return undefined;
	}
	const trimmed = header.trim();
	if (/^\d+(\.\d+)?$/.test(trimmed)) {
		return Math.min(Math.round(Number(trimmed) * 1000), 15_000);
	}
	const when = Date.parse(trimmed);
	if (!Number.isNaN(when)) {
		return Math.min(Math.max(0, when - Date.now()), 15_000);
	}
	return undefined;
}

/** Defs/refs from the on-disk code index when present, so the signature gate can require a real caller (P0-C.3.F2). */
function symbolLocationsForRoot(workspaceRoot: string): ((symbol: string) => SymbolLocations | undefined) | undefined {
	const dbPath = codeIndexDbPath(workspaceRoot);
	if (!existsSync(dbPath)) {
		return undefined;
	}
	let store: CodeIndexStore | undefined;
	return (symbol: string) => {
		try {
			store ??= CodeIndexStore.openWorkspace(workspaceRoot);
		} catch {
			return undefined;
		}
		const definitionFiles = [...new Set(store.intel.definitions(symbol, '', 10).map(hit => hit.path))];
		const defSet = new Set(definitionFiles);
		const callerFiles = [...new Set(store.intel.references(symbol, '', 60).references.map(hit => hit.path).filter(file => !defSet.has(file)))];
		if (definitionFiles.length === 0 && callerFiles.length === 0) {
			return undefined;
		}
		return { definitionFiles, callerFiles };
	};
}
