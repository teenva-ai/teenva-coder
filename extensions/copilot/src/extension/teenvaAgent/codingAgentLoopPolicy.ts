/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Raw } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { ChatFetchResponseType, ChatLocation, ChatResponse } from '../../../platform/chat/common/commonTypes';
import { getTextPart, toTextPart } from '../../../platform/chat/common/globalStringUtils';
import type { IChatEndpoint } from '../../../platform/networking/common/networking';
import {
	compactionBudget,
	estimateTokens,
	fallbackSummary,
	isSessionSummary,
	parseCompactCommand,
	partitionTranscript,
	serializeSessionLog,
	sessionLogPath,
	sessionLogRelative,
	sessionSummaryMessage,
	summarySystem,
	summaryTranscript,
} from '../../../../../teenva-agent/src/compaction.ts';
import { consultHook, type HookHandler } from '../../../../../teenva-agent/src/hooks.ts';
import { claimSession, releaseSession } from '../../../../../teenva-agent/src/isolation.ts';
import { createLoopDetectionState, inspectRepeatedCall, type LoopDetectionState } from '../../../../../teenva-agent/src/loop-detection.ts';
import { OUTPUT_LIMIT_NUDGE } from '../../../../../teenva-agent/src/prompt.ts';
import { redactSecrets } from '../../../../../teenva-agent/src/secrets.ts';
import type { Message } from '../../../../../teenva-agent/src/types.ts';
import {
	CODING_AGENT_SUMMARY_MAX_TOKENS,
	codingAgentMessagesToSummarize,
	codingAgentShouldCompact,
	codingAgentTailTokens,
	workspaceSnapshotFromMessages,
} from './codingAgentCompaction';
import { rebuildWorkspaceNow, teenvaCodingAgentContextText } from './codingAgentContextPrompt';
import { createWorkspaceHook } from './workspaceHooks';

export { OUTPUT_LIMIT_NUDGE };

const CONTEXT_OVERFLOW = /context length|context size|maximum context|too many tokens|context window|exceeds the available context/i;

const OVERFLOW_STOP = 'The request still does not fit after compaction. A tool result is refilling the window. Re-read it from .teenva/sessions instead of sending the same payload again.';

export interface CodingAgentToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: string;
	readonly isEdit: boolean;
}

export interface CodingAgentToolDecision {
	readonly blockMessage?: string;
	readonly stopTurn?: boolean;
	/** Claim refusals are shown in the chat stream as well as returned to the model. */
	readonly surface?: boolean;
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

export function createCodingAgentTurn(sessionId: string, workspaceHint: string | undefined, log: (line: string) => void): CodingAgentTurn {
	return new CodingAgentTurn(sessionId, workspaceHint, log);
}

/**
 * Per-turn coding-agent policies. The Copilot loop calls these only when
 * `useCopilotAgentLoop()` is on. State (loop detection, session claim, archive)
 * lives for that one turn.
 */
export class CodingAgentTurn {
	private readonly loop: LoopDetectionState = createLoopDetectionState();
	private readonly warnings = new Map<string, string>();
	private readonly prefixes = new Map<string, string>();
	private hook: HookHandler | undefined;
	private hookReady = false;
	private hookFailed = false;
	private claimedRoot: string | undefined;
	private tailAttempt = 0;
	private didOverflowRetry = false;
	private archive: Message[] = [];
	private readonly workspaceRoot: string | undefined;

	constructor(
		private readonly sessionId: string,
		workspaceHint: string | undefined,
		private readonly log: (line: string) => void,
	) {
		this.workspaceRoot = codingAgentWorkspaceRoot(workspaceHint);
	}

	/**
	 * Repeated-call check, tool_call hook, and the one-writer claim.
	 * A hard verdict or a blocking hook seeds `blockMessage` so the tool does not run.
	 */
	async decideToolCall(call: CodingAgentToolCall): Promise<CodingAgentToolDecision> {
		const parsed = parseToolInput(call.arguments);
		const verdict = inspectRepeatedCall(this.loop, call.name, parsed.input);
		if (verdict === 'hard') {
			return { blockMessage: `Stopped after 5 identical ${call.name} calls.`, stopTurn: true };
		}

		const handler = await this.loadHook();
		if (this.hookFailed) {
			return { blockMessage: 'required tool_call hook failed' };
		}
		const decision = await consultHook(handler, {
			event: 'tool_call',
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

		if (call.isEdit) {
			const refusal = this.claimForEdit();
			if (refusal) {
				const note = this.prefixes.get(call.id);
				return { blockMessage: note ? `${note}\n${refusal}` : refusal, surface: true };
			}
		}

		if (verdict === 'soft') {
			this.warnings.set(call.id, `Warning: ${call.name} was just called with the same arguments 3 times. Try a different approach.`);
		}
		return {};
	}

	/** tool_result hook, plus any soft-loop warning stored for this call. */
	async toolResultNotes(call: Pick<CodingAgentToolCall, 'id' | 'name' | 'arguments'>): Promise<CodingAgentToolResultNotes> {
		const prefix = this.prefixes.get(call.id) ?? '';
		let hookNote = '';
		if (!this.hookFailed) {
			const parsed = parseToolInput(call.arguments);
			const after = await consultHook(await this.loadHook(), {
				event: 'tool_result',
				tool: call.name,
				input: parsed.input,
				command: parsed.command,
				path: parsed.path,
			}, false);
			hookNote = after.note;
		}
		const warning = this.warnings.get(call.id) ?? '';
		const suffixParts = [hookNote, warning].filter(part => part.length > 0);
		return {
			prefix: prefix ? `${prefix}\n` : '',
			suffix: suffixParts.length ? `\n${suffixParts.join('\n')}` : '',
		};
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
			const converted = convertPrompt(messages);
			const manual = compactCommandFrom(converted.agents);
			const estimated = estimateTokens(converted.agents, converted.systemText);
			const should = codingAgentShouldCompact(estimated) || manual !== undefined;
			this.log(`[CodingAgent] tokens=${estimated} budget=${compactionBudget(0)} shouldCompact=${should} manual=${manual !== undefined}`);
			if (!should) {
				return undefined;
			}
			return await this.compact(converted, endpoint, location, token, manual);
		} catch (err) {
			this.log(`[CodingAgent] compaction failed: ${errorText(err)}`);
			return undefined;
		}
	}

	/** One overflow compaction. The caller retries the request once with the result. */
	async compactAfterOverflow(messages: Raw.ChatMessage[], endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken): Promise<Raw.ChatMessage[] | undefined> {
		try {
			return await this.compact(convertPrompt(messages), endpoint, location, token);
		} catch (err) {
			this.log(`[CodingAgent] overflow compaction failed: ${errorText(err)}`);
			return undefined;
		}
	}

	async archivePrompt(messages: Raw.ChatMessage[], finalText?: string): Promise<void> {
		const converted = convertPrompt(messages);
		const archived = [...converted.agents];
		if (finalText && archived.at(-1)?.content !== finalText) {
			archived.push({ role: 'assistant', content: finalText });
		}
		if (archived.length === 0) {
			return;
		}
		await this.remember(archived);
	}

	release(): void {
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
		} catch {
			this.hookFailed = true;
			this.hook = undefined;
		}
		return this.hook;
	}

	private async compact(converted: ConvertedPrompt, endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken, manual?: { focus: string; fold: boolean }): Promise<Raw.ChatMessage[] | undefined> {
		if (token.isCancellationRequested || converted.agents.length === 0) {
			return undefined;
		}
		const agents = manual ? dropTrailingCompactCommand(converted.agents) : converted.agents;
		const attempt = this.tailAttempt;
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
		if (head.length === 0) {
			this.log(`[CodingAgent] compaction attempt ${attempt} kept the whole transcript (tail ${tailTokens})`);
			return undefined;
		}
		await this.remember(converted.agents);
		const summarySource = attempt === 0 ? codingAgentMessagesToSummarize(agents) : summaryHead(head, tail);
		const summaryText = await this.summarize(summarySource, endpoint, location, token, manual?.focus);
		if (token.isCancellationRequested) {
			return undefined;
		}
		const summary = sessionSummaryMessage(summaryText, sessionLogRelative(this.sessionId));
		const tailRaw: Raw.ChatMessage[] = [];
		for (const message of tail) {
			const raw = converted.rawByAgent.get(message);
			if (raw) {
				tailRaw.push(raw);
			} else if (message.role === 'user') {
				tailRaw.push(userMessage(message.content));
			}
		}
		this.tailAttempt++;
		this.log(`[CodingAgent] compacted attempt ${attempt} head=${head.length} tail=${tailRaw.length} tailTokens=${tailTokens}`);
		const now = await this.workspaceNow(converted.agents);
		return [...converted.system, ...(now ? [systemMessage(now)] : []), userMessage(summary.content), ...tailRaw];
	}

	private async summarize(messages: Message[], endpoint: IChatEndpoint, location: ChatLocation, token: vscode.CancellationToken, focus?: string): Promise<string> {
		try {
			const response = await endpoint.makeChatRequest2({
				debugName: 'summarize',
				messages: [
					{ role: Raw.ChatRole.System, content: [toTextPart(summarySystem(focus))] },
					{ role: Raw.ChatRole.User, content: [toTextPart(summaryTranscript(messages))] },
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
			}, token);
			if (response.type === ChatFetchResponseType.Success && response.value.trim()) {
				return response.value.trim();
			}
			this.log(`[CodingAgent] summary request returned ${response.type}`);
		} catch (err) {
			this.log(`[CodingAgent] summary request failed: ${errorText(err)}`);
		}
		return fallbackSummary(messages);
	}

	/** Todos, git status, and files written, reloaded the way `buildSystemPrompt` does after compaction. */
	private async workspaceNow(messages: Message[]): Promise<string | undefined> {
		if (!this.workspaceRoot) {
			return undefined;
		}
		try {
			const snapshot = workspaceSnapshotFromMessages(messages);
			const [text, reloaded] = await Promise.all([
				rebuildWorkspaceNow({
					workspaceRoot: this.workspaceRoot,
					todos: snapshot.todos,
					filesWritten: snapshot.filesWritten,
					filesTouched: snapshot.filesTouched,
				}),
				teenvaCodingAgentContextText(this.workspaceRoot),
			]);
			const disk = reloaded.trim()
				? `# Reloaded from disk\n\nPrefer this over the summary, and over an older rules block, if they disagree.\n\n${reloaded.trim()}`
				: '';
			const combined = [disk, text.trim()].filter(part => part.length > 0).join('\n\n');
			return combined.length > 0 ? combined : undefined;
		} catch (err) {
			this.log(`[CodingAgent] workspace-now reload failed: ${errorText(err)}`);
			return undefined;
		}
	}

	private async remember(messages: Message[]): Promise<void> {
		const fresh = messages.filter(message => !isSessionSummary(message)).map(cloneMessage);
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
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, serializeSessionLog(this.archive), 'utf8');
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
}

function convertPrompt(messages: Raw.ChatMessage[]): ConvertedPrompt {
	const system: Raw.ChatMessage[] = [];
	const agents: Message[] = [];
	const rawByAgent = new Map<Message, Raw.ChatMessage>();
	const systemBits: string[] = [];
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
		agents.push(agent);
		rawByAgent.set(agent, raw);
	}
	return { system, agents, rawByAgent, systemText: systemBits.join('\n') };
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
