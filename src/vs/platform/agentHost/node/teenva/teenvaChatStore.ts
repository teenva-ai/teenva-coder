/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs/promises';
import { dirname, join } from '../../../../base/common/path.js';
import type { AgentSelection, ModelSelection } from '../../common/state/protocol/state.js';
import type { Turn } from '../../common/state/sessionState.js';
import type { ITeenvaMessage } from './teenvaRuntime.js';

/** One saved chat: what the window shows (`turns`) and what the model reads (`messages`). */
export interface ITeenvaSavedChat {
	readonly version: 1;
	readonly startTime: number;
	readonly modifiedTime: number;
	readonly workingDirectories: readonly string[];
	readonly model?: ModelSelection;
	readonly agent?: AgentSelection;
	readonly turns: readonly Turn[];
	readonly messages: readonly ITeenvaMessage[];
	/** Number of `messages` after each turn, by turn id. Going back to a turn cuts the messages there. */
	readonly messageCounts: Readonly<Record<string, number>>;
}

/** Keeps each chat of the Agents window in its own file. */
export class TeenvaChatStore {

	private readonly _writes = new Map<string, Promise<void>>();

	constructor(private readonly _folder: string) { }

	private _file(id: string): string {
		return join(this._folder, `${id.replace(/[^\w-]/g, '-')}.json`);
	}

	async read(id: string): Promise<ITeenvaSavedChat | undefined> {
		await this._writes.get(id);
		try {
			const saved = JSON.parse(await fs.readFile(this._file(id), 'utf8')) as ITeenvaSavedChat;
			return saved?.version === 1 ? saved : undefined;
		} catch {
			return undefined;
		}
	}

	/** Writes to a side file first, so a crash never leaves half a chat. */
	write(id: string, chat: ITeenvaSavedChat): Promise<void> {
		const text = JSON.stringify(chat);
		return this._queue(id, async () => {
			const file = this._file(id);
			await fs.mkdir(dirname(file), { recursive: true });
			await fs.writeFile(`${file}.tmp`, text, 'utf8');
			await fs.rename(`${file}.tmp`, file);
		});
	}

	delete(id: string): Promise<void> {
		return this._queue(id, () => fs.rm(this._file(id), { force: true }));
	}

	private _queue(id: string, work: () => Promise<void>): Promise<void> {
		const next = (this._writes.get(id) ?? Promise.resolve()).catch(() => undefined).then(work);
		this._writes.set(id, next);
		const forget = () => {
			if (this._writes.get(id) === next) {
				this._writes.delete(id);
			}
		};
		next.then(forget, forget);
		return next;
	}
}

/** The chat up to and including `turnId`, or an empty chat when it is undefined. */
export function cutChat<T extends Pick<ITeenvaSavedChat, 'turns' | 'messages' | 'messageCounts'>>(chat: T, turnId: string | undefined): T {
	const index = turnId === undefined ? -1 : chat.turns.findIndex(turn => turn.id === turnId);
	if (turnId !== undefined && index < 0) {
		return chat;
	}
	const turns = chat.turns.slice(0, index + 1);
	return {
		...chat,
		turns,
		messages: chat.messages.slice(0, turnId === undefined ? 0 : chat.messageCounts[turnId] ?? chat.messages.length),
		messageCounts: Object.fromEntries(turns.map(turn => [turn.id, chat.messageCounts[turn.id] ?? 0])),
	};
}
