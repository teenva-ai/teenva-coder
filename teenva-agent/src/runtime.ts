import { matchingGlobRules } from './context.ts';
import { compactConversation, compactionBudget, estimateTokens, parseCompactCommand, serializeSessionLog, sessionLogPath, sessionLogRelative, SMALL_TAIL_TOKENS, TAIL_TOKENS } from './compaction.ts';
import { goalPrompt } from './goals.ts';
import { consultHook } from './hooks.ts';
import { allocateSessionId, claimSession, releaseSession } from './isolation.ts';
import { inspectRepeatedCall, createLoopDetectionState } from './loop-detection.ts';
import { readMemories } from './memories.ts';
import { terminalNeedsApproval } from './plan-guard.ts';
import { SubagentRegistry, type PendingChild } from './subagents.ts';
import { ToolResultCache } from './tool-cache.ts';
import { buildSystemPrompt, EMPTY_AGENT_NUDGE, OUTPUT_LIMIT_NUDGE } from './prompt.ts';
import { mergeMcpTools } from './mcp-tools.ts';
import { definitionsNamed } from './tool-definitions.ts';
import { executeTool, skillCatalog, type ToolContext } from './tools.ts';
import { ModelError, type AgentMode, type Message, type ModelRequest, type RunOptions, type RunResult, type StopReason, type TeenvaHost, type ToolCall, type ToolDefinition, type ToolOutcome } from './types.ts';

const OVERFLOW_STOP = 'The last tool result has to be re-read from the history file on disk. The conversation still does not fit.';
const MAX_OUTPUT_NUDGES = 3;
const MAX_MISTAKES = 6;
const MAX_PROVIDER_RETRIES = 3;
const DEFAULT_MAX_TURNS = 40;
const EXPLORE_MAX_TURNS = 8;

const READ_SIDE = ['search', 'read_cached_output', 'ask_user', 'load_skill', 'git_status', 'diff_stat', 'failing_checks', 'fetch_url', 'web_search', 'ocr_image', 'transcribe_audio'];
const PARENT_TOOLS: Record<AgentMode, string[]> = {
	ask: READ_SIDE,
	plan: [...READ_SIDE, 'todo_write', 'present_plan'],
	agent: [...READ_SIDE, 'create_pull_request', 'todo_write', 'finish', 'task', 'resume_task', 'interrupt_task', 'best_of_n', 'speak', 'remember'],
	debug: [...READ_SIDE, 'create_pull_request', 'todo_write', 'finish', 'task', 'resume_task', 'interrupt_task', 'best_of_n', 'speak', 'remember'],
};

export async function runAgent(options: RunOptions): Promise<RunResult> {
	const sessionId = options.sessionId ?? allocateSessionId();
	const denied = claimSession(options.host.workspaceRoot, sessionId);
	if (denied) {
		return { stopReason: 'error', messages: [...(options.initialMessages ?? [])], stopDetail: denied };
	}
	try {
		const result = await runAgentHeld(options, sessionId);
		return { ...result, sessionId };
	} finally {
		releaseSession(options.host.workspaceRoot, sessionId);
	}
}

async function runAgentHeld(options: RunOptions, sessionId: string): Promise<RunResult> {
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
	if (options.userMessage !== undefined) {
		const literal = literalShellCommand(options.userMessage);
		if (literal && profile === 'parent') {
			push({ role: 'user', content: options.userMessage });
			if (terminalNeedsApproval(literal)) {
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
		push({ role: 'user', content: options.userMessage });
	}

	const cache = options.toolResultCache ?? new ToolResultCache();
	const filesAtStart = new Set((await options.host.listFiles()).map(file => file.path));
	const filesWritten = new Set<string>();
	const todos: ToolContext['todos'] = [];
	let checkpointId: string | undefined;
	let checkpointed = false;
	const loop = createLoopDetectionState();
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

	const runChild = async (input: { profile: 'explore' | 'review'; prompt: string; modelId?: string; resume?: Message[]; recordId: string }) => {
		const record = subagents.get(input.recordId);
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
			sessionId,
			sessionLogId: `${sessionId}-child-${++childLogs}`,
			steer: undefined,
			toolResultCache: cache,
			subagents,
			mode: 'ask',
			userMessage: undefined,
			initialMessages: [...prior, { role: 'user', content: childPrompt }],
			agentProfile: input.profile,
			isChild: true,
			aborted: () => record?.aborted === true,
			maxTurns: input.profile === 'explore' ? EXPLORE_MAX_TURNS : 12,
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

	const runAttempt = async (host: TeenvaHost, prompt: string) => {
		const child = await runAgent({
			...options,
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

	const mcpToolNames = new Set<string>();
	const ctx: ToolContext = {
		host: options.host,
		mode,
		vision: options.profile.vision,
		skills: options.skills ?? [],
		invokedSkills: new Set(options.invokedSkills ?? []),
		filesWritten,
		filesAtStart,
		ignoreLints: options.ignoreLints ?? false,
		todos,
		subagentModels,
		subagents,
		pendingChildren,
		runChild,
		runAttempt,
		ensureCheckpoint,
		approve: options.approve,
		cache,
		hook: options.hook,
		goal: options.goal,
		searchIndex: options.searchIndex,
		remote: options.remote,
		mcpToolNames,
	};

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
		const memories = await readMemories(options.host);
		let system = buildSystemPrompt(promptFields(memories));
		const manual = turn === 0 && !options.isChild ? parseCompactCommand(options.userMessage ?? '') : undefined;
		if (estimateTokens(messages, system) > compactionBudget(options.profile.maxInputTokens) || manual) {
			await consultHook(options.hook, { event: 'pre_compact' }, false);
			await compactNow(manual?.fold ? 0 : TAIL_TOKENS, manual?.focus);
			system = buildSystemPrompt(promptFields(memories));
		}

		let response;
		let retries = 0;
		let overflowAttempts = 0;
		const tools = await toolsForTurn(options.host, mode, profile, mcpToolNames);
		for (;;) {
			const abort = new AbortController();
			const watch = setInterval(() => {
				if (options.aborted?.()) {
					abort.abort();
				}
			}, 250);
			const request: ModelRequest = {
				system,
				messages: [...messages],
				tools,
				modelId: options.profile.id,
				profile,
				signal: abort.signal,
				onTextDelta: options.onAssistantDelta,
			};
			try {
				response = await options.model.complete(request);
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
					await (options.backoff ?? defaultBackoff)(retries);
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
		if (response.hitOutputLimit && toolCalls.length === 0) {
			outputNudges++;
			if (outputNudges > MAX_OUTPUT_NUDGES) {
				return stopped('output_limit', messages, checkpointId, 'The model hit its output limit 3 times in a row.');
			}
			noteAssistant(response.text);
			push({ role: 'assistant', content: response.text ?? '' });
			push({ role: 'user', content: OUTPUT_LIMIT_NUDGE });
			continue;
		}
		outputNudges = 0;

		if (toolCalls.length === 0) {
			const text = response.text ?? '';
			noteAssistant(text);
			push({ role: 'assistant', content: text });
			const steered = options.steer?.drain();
			if (steered) {
				push({ role: 'user', content: steered });
				continue;
			}
			if ((mode === 'agent' || mode === 'debug') && profile === 'parent' && emptyNudges < 1) {
				emptyNudges++;
				push({ role: 'user', content: EMPTY_AGENT_NUDGE });
				continue;
			}
			return { stopReason: 'model_stop', messages, finalText: text, checkpointId };
		}

		noteAssistant(response.text);
		push({
			role: 'assistant',
			content: response.text ?? '',
			toolCalls,
		});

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
			options.onTool?.({ id: call.id, name: call.name, input: call.input, phase: 'start' });
			let outcome: ToolOutcome;
			if (!decision.proceed) {
				outcome = { success: false, output: decision.note || `${call.name} was blocked by a hook` };
			} else {
				outcome = await executeTool(call.name, call.input, ctx);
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
			if (verdict === 'soft') {
				output += `\nWarning: ${call.name} was just called with the same arguments 3 times. Try a different approach.`;
			}
			options.onTool?.({ id: call.id, name: call.name, input: call.input, phase: 'end', success: outcome.success, output });
			push({
				role: 'tool',
				name: call.name,
				toolCallId: call.id,
				content: output,
				...(outcome.images && outcome.images.length > 0 ? { images: outcome.images } : {}),
			});
			if (outcome.success) {
				mistakes = 0;
			} else {
				mistakes++;
				if (mistakes >= MAX_MISTAKES) {
					return stopped('mistake_limit', messages, checkpointId, `${MAX_MISTAKES} tool calls failed in a row.`);
				}
			}
			if (outcome.endRun && outcome.success && (call.name === 'finish' || call.name === 'present_plan' || call.name === 'submit_review')) {
				const reason: StopReason = call.name === 'present_plan' ? 'plan' : 'finish';
				return { stopReason: reason, messages, finalText: outcome.output, checkpointId };
			}
		}
		for (const child of pendingChildren.splice(0)) {
			const promise = runChild({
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
	}

	function promptFields(memories: string | undefined) {
		return {
			maxOutputTokens: options.profile.maxOutputTokens,
			rules: options.rules ?? [],
			repoMap: options.repoMap,
			skillCatalog: skillCatalog(options.skills ?? []),
			goal: options.goal ? goalPrompt(options.goal) : undefined,
			memories,
			workspaceNow,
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
		messages.splice(0, messages.length, ...next);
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

	async function writeTranscript(): Promise<void> {
		if (transcript.length === 0) {
			return;
		}
		try {
			await options.host.writeFile(sessionLogPath(options.host.workspaceRoot, logId), serializeSessionLog(transcript));
		} catch {
			// The history file is a recovery aid. A failed write does not stop the run.
		}
	}

	function noteAssistant(text: string | undefined) {
		if (text) {
			options.onAssistantText?.(text);
		}
	}
}

async function toolsForTurn(
	host: RunOptions['host'],
	mode: AgentMode,
	profile: RunOptions['agentProfile'],
	mcpToolNames: Set<string>,
): Promise<ToolDefinition[]> {
	const builtin = toolsFor(mode, profile);
	let extra: ToolDefinition[] = [];
	try {
		extra = (await host.listMcpTools?.()) ?? [];
	} catch {
		extra = [];
	}
	const merged = mergeMcpTools(builtin, extra);
	mcpToolNames.clear();
	for (const name of merged.mcpNames) {
		mcpToolNames.add(name);
	}
	return merged.tools;
}

function toolsFor(mode: AgentMode, profile: RunOptions['agentProfile']): ToolDefinition[] {
	if (profile === 'explore') {
		return definitionsNamed(['search', 'read_cached_output', 'git_status', 'diff_stat', 'failing_checks']);
	}
	if (profile === 'review') {
		return definitionsNamed(['search', 'read_cached_output', 'submit_review']);
	}
	return definitionsNamed(PARENT_TOOLS[mode]);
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

async function defaultBackoff(attempt: number): Promise<void> {
	const ms = Math.min(1000 * 2 ** (attempt - 1), 15_000);
	await new Promise(resolve => setTimeout(resolve, ms));
}
