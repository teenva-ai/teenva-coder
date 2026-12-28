/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { loopStopMessage, REPEAT_LIMIT, REPEAT_WARNINGS, repeatedStep, replyLoopNudge, ReplyWatch, stepLoopNudge, type ReplyPart, type TurnStep } from '../../../../../teenva-agent/src/repeat-guard.ts';
import type { IResponseDelta } from '../../platform/networking/common/fetch';
import { repeatGuardEnabled } from './codingAgentGuardSettings';

type ChatMessage = vscode.LanguageModelChatMessage | vscode.LanguageModelChatMessage2;

function message(role: vscode.LanguageModelChatMessageRole, text: string): vscode.LanguageModelChatMessage {
	return new vscode.LanguageModelChatMessage(role, [new vscode.LanguageModelTextPart(text)]);
}

/** The steps of the running turn: every reply since the user's last request, with its tool calls and their results. */
export function turnSteps(messages: readonly ChatMessage[]): TurnStep[] {
	let start = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		// A note that the agent put after a tool result is not a new request.
		if (isUserText(messages[index]) && !hasResults(messages[index - 1])) {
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

function isUserText(message: ChatMessage): boolean {
	return message.role === vscode.LanguageModelChatMessageRole.User && !hasResults(message) && message.content.some(part => part instanceof vscode.LanguageModelTextPart && part.value.trim().length > 0);
}

/**
 * Stops a model that goes in circles, for every agent that uses this model: the editor's own loop and the agent host.
 * One instance per request. The notes go to the model only and are not kept in the chat.
 */
export class RepeatGuard {

	static create(messages: readonly ChatMessage[]): RepeatGuard | undefined {
		return repeatGuardEnabled() ? new RepeatGuard(messages) : undefined;
	}

	/** Set when the turn has to end instead of another request. Shown to the user. */
	stop: string | undefined;
	/** What to send after the conversation. */
	readonly notes: vscode.LanguageModelChatMessage[] = [];
	private readonly watches = new Map<ReplyPart, ReplyWatch>();
	private loop: { part: ReplyPart; piece: string; keep: string } | undefined;
	private readonly inputRead = new Map<string, number>();
	private cuts = 0;

	private constructor(messages: readonly ChatMessage[]) {
		const repeat = repeatedStep(wholeTurn(messages) ?? turnSteps(messages));
		if (!repeat) {
			return;
		}
		if (repeat.times >= REPEAT_LIMIT + REPEAT_WARNINGS) {
			this.stop = loopStopMessage(repeat.what);
			return;
		}
		this.notes.push(message(vscode.LanguageModelChatMessageRole.User, stepLoopNudge(repeat)));
	}

	/** True once this reply is a loop. The request should be cancelled then. */
	read(delta: IResponseDelta): boolean {
		if (delta.retryReason) {
			this.watches.clear();
			this.inputRead.clear();
			this.loop = undefined;
		}
		const thinking = delta.thinking && 'text' in delta.thinking ? delta.thinking.text : undefined;
		this.watch('thinking', Array.isArray(thinking) ? thinking.join('') : thinking);
		this.watch('text', delta.text);
		for (const update of delta.copilotToolCallStreamUpdates ?? []) {
			// Each update carries the whole input so far.
			const id = update.id ?? update.name;
			this.watch('tool input', update.arguments.slice(this.inputRead.get(id) ?? 0));
			this.inputRead.set(id, update.arguments.length);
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

	/** After a reply was cut: prepares the next try, or sets `stop` when it was the third one. Returns what happened, for the log. */
	afterCut(): string {
		const { part, piece, keep } = this.loop!;
		this.loop = undefined;
		this.watches.clear();
		this.inputRead.clear();
		this.cuts++;
		if (this.cuts >= REPEAT_WARNINGS) {
			this.stop = loopStopMessage(`the same ${part}`);
		} else {
			this.notes.length = 0;
			if (part === 'text' && keep.trim()) {
				this.notes.push(message(vscode.LanguageModelChatMessageRole.Assistant, keep.trimEnd()));
			}
			this.notes.push(message(vscode.LanguageModelChatMessageRole.User, replyLoopNudge(part, piece)));
		}
		return `${part} repeated (${this.cuts} of ${REPEAT_WARNINGS}): ${piece.replace(/\s+/g, ' ').slice(0, 120)}`;
	}
}
