/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Raw } from '@vscode/prompt-tsx';
import { isCoderRole, type CoderRole } from '../../../../../teenva-agent/src/chat-selection.ts';
import { isSessionSummary } from '../../../../../teenva-agent/src/compaction.ts';
import { coderTurnMetadata, FrozenSystem, isLoopNote, markLoopNote, newCoderTurn, PromptCacheLog, TurnContext, turnContextIn, TURN_UPDATE_HEADER, turnUpdate, withoutTurnContext, withTurnContext, type CoderTurn, type SentTool } from '../../../../../teenva-agent/src/stable-prompt.ts';
import { getTextPart, toTextPart } from '../../platform/chat/common/globalStringUtils';

const cacheLog = new PromptCacheLog();

type CustomMetadata = Record<string, string | number | boolean | undefined>;

/** Only the turn keys of a request's metadata. */
export function onlyTurnMetadata(custom: CustomMetadata | undefined): CustomMetadata | undefined {
	const id = custom?.teenvaTurnId;
	const role = custom?.teenvaRole;
	return typeof id === 'string' && id ? coderTurnMetadata({ id, role: isCoderRole(role) ? role : 'helper' }) : undefined;
}

export function helperTurnMetadata(): CustomMetadata {
	return coderTurnMetadata(newCoderTurn('helper'));
}

function textOf(message: Raw.ChatMessage): string {
	return 'content' in message && message.content !== undefined ? getTextPart(message.content) : '';
}

const coreId = (id: string) => id.split('__vscode-')[0];

function lastIndex(messages: readonly Raw.ChatMessage[], test: (message: Raw.ChatMessage) => boolean): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		if (test(messages[index])) {
			return index;
		}
	}
	return -1;
}

function mapText(message: Raw.ChatMessage, change: (text: string) => string): Raw.ChatMessage {
	const text = textOf(message);
	const next = change(text);
	if (next === text) {
		return message;
	}
	const others = message.content.filter(part => part.type !== Raw.ChatCompletionContentPartKind.Text);
	return { ...message, content: [toTextPart(next), ...others] };
}

export function messageTurnContext(message: Raw.ChatMessage): string {
	return message.role === Raw.ChatRole.User ? turnContextIn(textOf(message)) : '';
}

export function dropTurnContext(message: Raw.ChatMessage): Raw.ChatMessage {
	return message.role === Raw.ChatRole.User ? mapText(message, withoutTurnContext) : message;
}

export function addTurnContext(message: Raw.ChatMessage, body: string): Raw.ChatMessage {
	return message.role === Raw.ChatRole.User ? mapText(message, text => withTurnContext(text, body)) : message;
}

export function loopNoteMessage(text: string): Raw.ChatMessage {
	return { role: Raw.ChatRole.User, content: [toTextPart(markLoopNote(text))] };
}

/** Index of the latest tool result of this turn, or -1. */
function latestResult(messages: readonly Raw.ChatMessage[]): number {
	let index = messages.length - 1;
	while (index >= 0 && messages[index].role === Raw.ChatRole.User && isLoopNote(textOf(messages[index]))) {
		index--;
	}
	const last = messages[index];
	return last?.role === Raw.ChatRole.Tool && last.toolCallId ? index : -1;
}

const byTurn = new WeakMap<object, StablePrompt>();

/** Ties the state to the conversation turn, so the prompt builder finds it. */
export function attachStablePrompt(turn: object, stable: StablePrompt): void {
	byTurn.set(turn, stable);
}

export function stablePromptFor(turn: object | undefined): StablePrompt | undefined {
	return turn ? byTurn.get(turn) : undefined;
}

/** What stays fixed in the prompt of one turn. One instance per loop. */
export class StablePrompt {
	readonly turn: CoderTurn;
	readonly context = new TurnContext();
	/** Set by the agent prompt. Other prompts are left as they are. */
	active = false;
	private readonly system = new FrozenSystem<Raw.ChatMessage>(textOf);
	/** Notes by the tool call whose result carries them. They stay there for the rest of the turn. */
	private readonly notes = new Map<string, string>();
	/** Late per-turn text by the tool call that carries it. An empty key means it moved into the block. */
	private readonly late = new Map<string, string>();
	private readonly reasons = new Set<string>();
	private sent = false;
	private promptNote: { readonly at: string; readonly note: string } | undefined;

	constructor(role: CoderRole, private readonly sessionId: string, readonly request: string, private readonly log: (line: string) => void) {
		this.turn = newCoderTurn(role);
	}

	get metadata(): CustomMetadata {
		return coderTurnMetadata(this.turn);
	}

	/** Names the cause of the next cache miss. */
	expectMiss(reason: string): void {
		this.reasons.add(reason);
	}

	/** The hook note of the first request stays on that message for the whole turn. */
	withPromptNote(messages: Raw.ChatMessage[], note: string): Raw.ChatMessage[] {
		if (note) {
			const last = messages[lastIndex(messages, message => message.role === Raw.ChatRole.User)];
			if (last) {
				this.promptNote = { at: textOf(last), note: markLoopNote(note) };
			}
		}
		const kept = this.promptNote;
		if (!kept) {
			return messages;
		}
		const index = lastIndex(messages, message => message.role === Raw.ChatRole.User && textOf(message) === kept.at);
		if (index < 0) {
			return messages;
		}
		const copy = messages.slice();
		copy[index] = { ...copy[index], content: [...copy[index].content, toTextPart(`\n\n${kept.note}`)] };
		return copy;
	}

	/** The prompt with the system messages of the first request. Later changes go on the latest tool result. */
	hold(messages: Raw.ChatMessage[]): Raw.ChatMessage[] {
		if (!this.active) {
			return messages;
		}
		const at = latestResult(messages);
		const held = this.system.hold(messages.filter(message => message.role === Raw.ChatRole.System), at >= 0);
		if (held.changed.length) {
			this.log(`[CodingAgent] system prompt kept; changed since the turn began: ${held.changed.join(',')}${held.note ? ' (sent as a note)' : ''}`);
		}
		const target = messages[at];
		if (target?.role === Raw.ChatRole.Tool && target.toolCallId) {
			const late = this.context.takeLate();
			const note = turnUpdate([held.note, late]);
			if (note) {
				const id = coreId(target.toolCallId);
				if (late) {
					this.late.set(id, [this.late.get(id), late].filter(Boolean).join('\n\n'));
				}
				const earlier = this.notes.get(id);
				this.notes.set(id, earlier ? `${earlier}\n\n${note}` : note);
			}
		}
		const rest = messages.filter(message => message.role !== Raw.ChatRole.System).map(message => {
			const note = message.role === Raw.ChatRole.Tool && message.toolCallId ? this.notes.get(coreId(message.toolCallId)) : undefined;
			return note ? { ...message, content: [...message.content, toTextPart(`\n\n${note}`)] } : message;
		});
		return [...held.messages, ...rest];
	}

	/**
	 * After a compaction: blocks of earlier turns go, and this turn's block and late text stay with its request.
	 * `request` is this turn's request in `history`, when it is there.
	 */
	afterCompaction(history: Raw.ChatMessage[], request: Raw.ChatMessage | undefined): Raw.ChatMessage[] {
		this.expectMiss('compaction');
		const present = new Set(history.flatMap(message => message.role === Raw.ChatRole.Tool && message.toolCallId && textOf(message).includes(TURN_UPDATE_HEADER) ? [coreId(message.toolCallId)] : []));
		for (const [id, text] of [...this.late]) {
			if (id && !present.has(id)) {
				this.late.delete(id);
				this.late.set('', [this.late.get(''), text].filter(Boolean).join('\n\n'));
			}
		}
		const moved = this.late.get('') ?? '';
		const body = [this.context.body, moved].filter(Boolean).join('\n\n');
		let kept = request !== undefined && history.includes(request) ? request : undefined;
		if (!kept && this.context.body) {
			kept = history[lastIndex(history, message => messageTurnContext(message) === this.context.body)];
		}
		const out = history.map(message => {
			if (message !== kept) {
				return dropTurnContext(message);
			}
			return moved ? addTurnContext(dropTurnContext(message), body) : addTurnContext(message, body);
		});
		if (!kept && body) {
			// A subagent's request is not put back by the compaction, so its block goes with the summary.
			const summary = out.findIndex(message => message.role === Raw.ChatRole.User && isSessionSummary({ role: 'user', content: textOf(message) }));
			if (summary >= 0) {
				out[summary] = { ...out[summary], content: [...out[summary].content, toTextPart(`\n\n${turnUpdate([body])}`)] };
			}
		}
		return out;
	}

	/** Writes the cache line for a request that is about to be sent. */
	record(messages: readonly Raw.ChatMessage[], tools: readonly SentTool[]): void {
		try {
			const reasons = [...this.reasons];
			this.reasons.clear();
			if (!this.sent) {
				reasons.unshift('new_turn');
				this.sent = true;
			}
			// Each subagent has its own conversation.
			const key = this.turn.role === 'main' && this.sessionId ? this.sessionId : this.turn.id;
			this.log(`[PromptCache] ${cacheLog.record(key, this.turn, {
				system: messages.filter(message => message.role === Raw.ChatRole.System).map(textOf),
				tools,
				history: messages.filter(message => message.role !== Raw.ChatRole.System).map(message => ({
					role: message.role === Raw.ChatRole.User ? 'user' : message.role === Raw.ChatRole.Tool ? 'tool' : 'assistant',
					text: message.role === Raw.ChatRole.Assistant && message.toolCalls?.length ? `${textOf(message)}\n${JSON.stringify(message.toolCalls)}` : textOf(message),
				})),
				reasons,
			})}`);
		} catch {
			// Logging never stops a request.
		}
	}
}
