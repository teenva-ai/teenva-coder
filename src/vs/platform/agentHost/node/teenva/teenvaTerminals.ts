/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { removeAnsiEscapeCodes } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { buildNonPtyShellTerminalUri } from '../../common/nonPtyShellTerminalUri.js';
import { TerminalClaimKind } from '../../common/state/protocol/state.js';
import { ResponsePartKind, ToolCallStatus, ToolResultContentType, type ToolResultContent, type Turn } from '../../common/state/sessionState.js';
import { IAgentHostTerminalManager } from '../agentHostTerminalManager.js';
import type { ITeenvaTerminals } from './teenvaFeatures.js';
import type { ITeenvaCommandOutput } from './teenvaRuntime.js';

/** Finished terminals that stay in memory per chat. Older ones are shown from the saved end of their output. */
const MAX_FINISHED = 50;
/** Characters of the end of the output that are saved with the chat. */
const MAX_PREVIEW = 30_000;
const MAX_TITLE = 80;

/** An escape sequence that the next piece may complete. */
const OPEN_ESCAPE = /\x1b(?:\[[=?>!]?[\d;:]*["$#'* ]?|\][^\x07\x1b\r\n]*\x1b?|[ #%()*+\-./])?$/;
const MAX_OPEN_ESCAPE = 1024;

type TerminalBlock = Extract<ToolResultContent, { type: ToolResultContentType.Terminal }>;

interface ICommandTerminal {
	readonly block: TerminalBlock;
	/** The end of the output. */
	preview: string;
	cut: boolean;
	openEscape: string;
}

export interface ITeenvaTerminalsOwner {
	/** Where the chat stores its data. */
	readonly storage: URI;
	readonly chat: URI;
	/** The session that owns the chat now. A chat can move to another session. */
	readonly session: () => URI;
}

/** Shows the commands of one chat as output-only terminals while they run. */
export class TeenvaTerminals extends Disposable implements ITeenvaTerminals {

	private readonly _running = new Map<string, ICommandTerminal>();
	private readonly _finished: string[] = [];

	constructor(
		private readonly _owner: ITeenvaTerminalsOwner,
		@IAgentHostTerminalManager private readonly _terminalManager: IAgentHostTerminalManager,
	) {
		super();
	}

	handle(event: ITeenvaCommandOutput): ToolResultContent | undefined {
		if (this._store.isDisposed) {
			return undefined;
		}
		if (event.phase === 'start') {
			return this._start(event);
		}
		const terminal = this._running.get(event.commandId);
		if (!terminal) {
			return undefined;
		}
		if (event.phase === 'data') {
			this._append(terminal, event.text ?? '');
			return undefined;
		}
		return this._end(event, terminal);
	}

	private _start(event: ITeenvaCommandOutput): ToolResultContent | undefined {
		if (this._running.has(event.commandId)) {
			return undefined;
		}
		const session = this._owner.session();
		const { storage, chat } = this._owner;
		// The window finds a saved terminal by the tool call in the query. The path keeps the commands of one call apart.
		const link = URI.parse(buildNonPtyShellTerminalUri(storage, session, chat, event.toolCallId));
		const resource = link.with({ path: `${link.path}/${event.commandId}` }).toString();
		const line = event.command.replace(/\s+/g, ' ').trim();
		const title = line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE)}…` : line;
		this._terminalManager.createOutputTerminal(resource, {
			title,
			claim: { kind: TerminalClaimKind.Session, session: session.toString(), chat: chat.toString(), toolCallId: event.toolCallId },
		});
		const block: TerminalBlock = { type: ToolResultContentType.Terminal, resource, title, isPty: false };
		this._running.set(event.commandId, { block, preview: '', cut: false, openEscape: '' });
		return block;
	}

	private _append(terminal: ICommandTerminal, data: string): void {
		// These terminals show plain text.
		const raw = terminal.openEscape + data;
		const open = OPEN_ESCAPE.exec(raw)?.[0] ?? '';
		terminal.openEscape = open.length <= MAX_OPEN_ESCAPE ? open : '';
		const text = removeAnsiEscapeCodes(raw.slice(0, raw.length - terminal.openEscape.length));
		if (!text) {
			return;
		}
		this._terminalManager.appendOutputTerminalData(terminal.block.resource, text);
		const all = terminal.preview + text;
		terminal.cut ||= all.length > MAX_PREVIEW;
		terminal.preview = all.slice(-MAX_PREVIEW);
	}

	private _end(event: ITeenvaCommandOutput, terminal: ICommandTerminal): ToolResultContent {
		const { resource } = terminal.block;
		this._running.delete(event.commandId);
		this._terminalManager.finalizeOutputTerminal(resource, event.exitCode);
		this._finished.push(resource);
		while (this._finished.length > MAX_FINISHED) {
			this._terminalManager.disposeTerminal(this._finished.shift()!);
		}
		// Not marked as truncated: the window would then offer the full output, which is not stored.
		const preview = terminal.cut
			? `${localize('teenva.terminal.cut', "[Only the end of the output is kept.]")}\n${terminal.preview.slice(terminal.preview.indexOf('\n') + 1)}`
			: terminal.preview;
		return { ...terminal.block, result: { ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }), preview } };
	}

	/** The window shows a finished command from its `result`. Only commands that were still running when the chat was saved have none. */
	restore(turns: readonly Turn[]): void {
		for (const part of turns.flatMap(turn => turn.responseParts)) {
			if (part.kind !== ResponsePartKind.ToolCall || part.toolCall.status !== ToolCallStatus.Completed) {
				continue;
			}
			const content = part.toolCall.content ?? [];
			content.forEach((block, index) => {
				// A forked chat can name a terminal that still runs in the first chat.
				if (block.type === ToolResultContentType.Terminal && !block.result && !this._terminalManager.getTerminalState(block.resource)) {
					content[index] = { ...block, result: { preview: localize('teenva.terminal.lost', "The output of this background command was not kept.") } };
				}
			});
		}
	}

	override dispose(): void {
		for (const { block } of this._running.values()) {
			// An open window must not wait for more output.
			this._terminalManager.finalizeOutputTerminal(block.resource, undefined);
			this._terminalManager.disposeTerminal(block.resource);
		}
		this._running.clear();
		for (const resource of this._finished.splice(0)) {
			this._terminalManager.disposeTerminal(resource);
		}
		super.dispose();
	}
}
