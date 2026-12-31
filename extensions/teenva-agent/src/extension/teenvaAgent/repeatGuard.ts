/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { loopStopMessage, REPEAT_LIMIT, REPEAT_WARNINGS, repeatedStep, replyLoopNudge, ReplyWatch, stepLoopNudge, type ReplyPart, type TurnStep } from '../../../../../teenva-agent/src/repeat-guard.ts';
import { CAP_RETRIES, identicalReadSearch, isReadOrSearchTool, overThinkingCap, replyCapKind, thinkingCapNudge, thinkingCapStop, type CapKind } from '../../../../../teenva-agent/src/reply-limits.ts';
import { isLoopNote, markLoopNote } from '../../../../../teenva-agent/src/stable-prompt.ts';
import type { IResponseDelta } from '../../platform/networking/common/fetch';
import { repeatGuardEnabled } from './codingAgentGuardSettings';

export interface RepeatGuardOptions {
	readonly mode?: string;
	readonly role?: string;
	readonly subAgentName?: string;
}

type ChatMessage = vscode.LanguageModelChatMessage | vscode.LanguageModelChatMessage2;

function message(role: vscode.LanguageModelChatMessageRole, text: string): vscode.LanguageModelChatMessage {
	return new vscode.LanguageModelChatMessage(role, [new vscode.LanguageModelTextPart(text)]);
}

/** The steps of the running turn: every reply since the user's last request, with its tool calls and their results. */
export function turnSteps(messages: readonly ChatMessage[]): TurnStep[] {
	let start = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		// A note that the agent put after a tool result is not a new request.
		if (isUserText(messages[index]) && !hasResults(messages[index - 1]) && !isNote(messages[index])) {
			start = index + 1;
			break;
		}
	}
	const running = messages.slice(start);
	const results = new Map<string, string>();
	for (const message of running) {
		for (const part of message.content) {
			if (part instanceof vscode.LanguageModelToolResultPart || part instanceof vscode.LanguageModelToolResultPart2) {
				results.set(part.callId, part.content.map(item => item instanceof vscode.LanguageModelTextPart ? item.value : '').join(''));
			}
		}
	}
	return running.filter(message => message.role === vscode.LanguageModelChatMessageRole.Assistant).map(message => {
		const step = { text: '', thinking: '', calls: [] as { name: string; input: unknown; result: string }[] };
		for (const part of message.content) {
			if (part instanceof vscode.LanguageModelTextPart) {
				step.text += part.value;
			} else if (part instanceof vscode.LanguageModelThinkingPart) {
				step.thinking += Array.isArray(part.value) ? part.value.join('') : part.value;
			} else if (part instanceof vscode.LanguageModelToolCallPart) {
				step.calls.push({ name: part.name, input: part.input, result: results.get(part.callId) ?? '' });
			}
		}
		return step;
	});
}

/** The steps of a whole turn, by the id of a tool call in the prompt that is sent. A compacted prompt holds only the last few. */
const wholeTurns = new Map<string, readonly TurnStep[]>();

const coreId = (id: string) => id.split('__vscode-')[0];

export function rememberTurnSteps(callId: string, steps: readonly TurnStep[]): void {
	const id = coreId(callId);
	wholeTurns.delete(id);
	wholeTurns.set(id, steps);
	while (wholeTurns.size > 8) {
		wholeTurns.delete(wholeTurns.keys().next().value as string);
	}
}

function wholeTurn(messages: readonly ChatMessage[]): readonly TurnStep[] | undefined {
	if (wholeTurns.size === 0) {
		return undefined;
	}
	for (let index = messages.length - 1; index >= 0; index--) {
		for (const part of messages[index].content) {
			if (part instanceof vscode.LanguageModelToolCallPart) {
				return wholeTurns.get(coreId(part.callId));
			}
		}
	}
	return undefined;
}

function hasResults(message: ChatMessage | undefined): boolean {
	return message?.content.some(part => part instanceof vscode.LanguageModelToolResultPart || part instanceof vscode.LanguageModelToolResultPart2) ?? false;
}

function isNote(message: ChatMessage): boolean {
	return isLoopNote(message.content.map(part => part instanceof vscode.LanguageModelTextPart ? part.value : '').join(''));
}

function isUserText(message: ChatMessage): boolean {
	return message.role === vscode.LanguageModelChatMessageRole.User && !hasResults(message) && message.content.some(part => part instanceof vscode.LanguageModelTextPart && part.value.trim().length > 0);
}

/**
 * Stops a model that goes in circles, for every agent that uses this model: the editor's own loop and the agent host.
 * One instance per request. The notes go to the model only and are not kept in the chat.
 */
export class RepeatGuard {

	/** With `marked`, the notes are marked so the server does not read them as the user's request. */
	static create(messages: readonly ChatMessage[], marked = false, options: RepeatGuardOptions = {}): RepeatGuard | undefined {
		return repeatGuardEnabled() ? new RepeatGuard(messages, marked, options) : undefined;
	}

	/** Set when the turn has to end instead of another request. Shown to the user. */
	stop: string | undefined;
	/** What to send after the conversation. */
	readonly notes: vscode.LanguageModelChatMessage[] = [];
	private readonly watches = new Map<ReplyPart, ReplyWatch>();
	private loop: { part: ReplyPart; piece: string; keep: string; cap?: CapKind } | undefined;
	private readonly inputRead = new Map<string, number>();
	private readonly replyCalls: { name: string; input: unknown }[] = [];
	private thinkingChars = 0;
	private cuts = 0;
	private capCuts = 0;
	private readonly cap: CapKind | undefined;

	private constructor(messages: readonly ChatMessage[], private readonly marked: boolean, options: RepeatGuardOptions) {
		this.cap = replyCapKind(options);
		const steps = wholeTurn(messages) ?? turnSteps(messages);
		const last = steps.at(-1);
		const identical = last ? identicalReadSearch(last.calls) : undefined;
		if (identical) {
			this.stop = loopStopMessage(identical.what);
			return;
		}
		const repeat = repeatedStep(steps);
		if (!repeat) {
			return;
		}
		if (repeat.times >= REPEAT_LIMIT + REPEAT_WARNINGS) {
			this.stop = loopStopMessage(repeat.what);
			return;
		}
		this.note(stepLoopNudge(repeat));
	}

	private note(text: string): void {
		this.notes.push(message(vscode.LanguageModelChatMessageRole.User, this.marked ? markLoopNote(text) : text));
	}

	/** True once this reply is a loop. The request should be cancelled then. */
	read(delta: IResponseDelta): boolean {
		if (delta.retryReason) {
			this.watches.clear();
			this.inputRead.clear();
			this.replyCalls.length = 0;
			this.thinkingChars = 0;
			this.loop = undefined;
		}
		const thinking = delta.thinking && 'text' in delta.thinking ? delta.thinking.text : undefined;
		const thinkingText = Array.isArray(thinking) ? thinking.join('') : thinking;
		if (thinkingText && this.cap === 'thinking') {
			this.thinkingChars += thinkingText.length;
			if (!this.loop && overThinkingCap(this.thinkingChars)) {
				this.loop = { part: 'thinking', piece: 'the thinking limit', keep: '', cap: 'thinking' };
				return true;
			}
		}
		this.watch('thinking', thinkingText);
		this.watch('text', delta.text);
		for (const update of delta.copilotToolCallStreamUpdates ?? []) {
			// Each update carries the whole input so far.
			const id = update.id ?? update.name;
			const added = update.arguments.slice(this.inputRead.get(id) ?? 0);
			this.watch('tool input', added);
			this.inputRead.set(id, update.arguments.length);
			if (this.cap === 'read-input' && isReadOrSearchTool(update.name ?? '') && !this.loop && overThinkingCap(update.arguments.length)) {
				this.loop = { part: 'tool input', piece: 'the read or search input limit', keep: '', cap: 'read-input' };
			}
		}
		for (const call of delta.copilotToolCalls ?? []) {
			let input: unknown = {};
			try {
				input = JSON.parse(call.arguments || '{}');
			} catch {
				input = call.arguments;
			}
			this.replyCalls.push({ name: call.name, input });
			const identical = identicalReadSearch(this.replyCalls);
			if (identical && !this.loop) {
				this.stop = loopStopMessage(identical.what);
				this.loop = { part: 'tool input', piece: identical.what, keep: '' };
			}
		}
		return this.loop !== undefined;
	}

	private watch(part: ReplyPart, text: string | undefined): void {
		if (!text || this.loop) {
			return;
		}
		let watch = this.watches.get(part);
		if (!watch) {
			this.watches.set(part, watch = new ReplyWatch(part));
		}
		const found = watch.push(text);
		if (found) {
			this.loop = { part, ...found };
		}
	}

	get looping(): boolean {
		return this.loop !== undefined;
	}

	/** After a reply was cut: prepares the next try, or sets `stop`. Cap cuts get one retry. Returns what happened, for the log. */
	afterCut(): string {
		const { part, piece, keep, cap } = this.loop!;
		this.loop = undefined;
		this.watches.clear();
		this.inputRead.clear();
		this.replyCalls.length = 0;
		this.thinkingChars = 0;
		if (cap) {
			this.capCuts++;
			if (this.capCuts > CAP_RETRIES) {
				this.stop = thinkingCapStop();
			} else {
				this.notes.length = 0;
				this.note(thinkingCapNudge(cap));
			}
			return `${cap} cap (${this.capCuts} of ${CAP_RETRIES})`;
		}
		this.cuts++;
		if (this.stop) {
			return `stopped: ${this.stop}`;
		}
		if (this.cuts >= REPEAT_WARNINGS) {
			this.stop = loopStopMessage(`the same ${part}`);
		} else {
			this.notes.length = 0;
			if (part === 'text' && keep.trim()) {
				this.notes.push(message(vscode.LanguageModelChatMessageRole.Assistant, keep.trimEnd()));
			}
			this.note(replyLoopNudge(part, piece));
		}
		return `${part} repeated (${this.cuts} of ${REPEAT_WARNINGS}): ${piece.replace(/\s+/g, ' ').slice(0, 120)}`;
	}
}
