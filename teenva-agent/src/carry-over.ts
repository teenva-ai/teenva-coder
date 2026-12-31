/**
 * Carry-over for the next turn: the earlier answer, the files it wrote, leftover todos, and which
 * earlier results are still valid because their files have not changed.
 */

import { hashText } from './agent-memory/text.ts';
import type { ResultHash, TaskSnapshot, TaskState } from './agent-memory/task-state.ts';

const CONTINUE = /\b(?:continue|resume|carry on|finish (?:the )?(?:leftover|open|remaining)|the leftover)\b/i;

export function asksToContinue(query: string | undefined): boolean {
	return CONTINUE.test(query ?? '');
}

export function asksHowWorkWasDone(query: string | undefined): boolean {
	return /\b(?:how (?:was|were|did) (?:the |this |that )?(?:work|task|analysis|it)|how was this done|steps? (?:document|taken|you took)|what did you do|show (?:the |your )?steps)\b/i.test(query ?? '');
}

export function fileHash(text: string): string {
	return hashText(text);
}

/** Hash of a file that is still on disk. Missing files are stale. */
export function validityOf(hashes: readonly ResultHash[], current: ReadonlyMap<string, string | undefined>): { valid: string[]; stale: string[] } {
	const valid: string[] = [];
	const stale: string[] = [];
	for (const item of hashes) {
		const now = current.get(item.path);
		if (now && now === item.hash) {
			valid.push(item.path);
		} else {
			stale.push(item.path);
		}
	}
	return { valid, stale };
}

export function hashesFromFiles(files: ReadonlyMap<string, string>): ResultHash[] {
	return [...files].map(([path, text]) => ({ path, hash: fileHash(text) }));
}

export function formatCarryOver(input: {
	answer: string;
	written: readonly string[];
	valid: readonly string[];
	stale: readonly string[];
	leftover: readonly string[];
	resumeLeftover: boolean;
}): string {
	if (!input.answer && input.written.length === 0 && input.leftover.length === 0 && input.valid.length === 0 && input.stale.length === 0) {
		return '';
	}
	const lines = ['# Earlier result'];
	if (input.answer) {
		lines.push(input.answer);
	}
	if (input.written.length > 0) {
		lines.push(`Wrote: ${input.written.join(', ')}`);
	}
	if (input.valid.length > 0) {
		lines.push(`Still valid (files unchanged): ${input.valid.join(', ')}`);
	}
	if (input.stale.length > 0) {
		lines.push(`No longer valid (files changed or missing): ${input.stale.join(', ')}`);
	}
	if (input.leftover.length > 0) {
		if (input.resumeLeftover) {
			lines.push('The user asked to continue. Resume these leftover todos:');
			for (const item of input.leftover) {
				lines.push(`- ${item}`);
			}
		} else {
			lines.push('Leftover todos from the finished turn. Do not resume them unless the user asks to continue:');
			for (const item of input.leftover) {
				lines.push(`- ${item}`);
			}
		}
	}
	return lines.join('\n');
}

export function carryFromSnapshot(snapshot: Partial<TaskSnapshot> | undefined): { answer: string; written: string[]; hashes: ResultHash[]; leftover: string[] } {
	if (!snapshot) {
		return { answer: '', written: [], hashes: [], leftover: [] };
	}
	const state = {
		lastAnswer: snapshot.lastAnswer ?? '',
		writtenPaths: snapshot.writtenPaths ?? [],
		resultHashes: snapshot.resultHashes ?? [],
		leftoverTodos: snapshot.leftoverTodos ?? [],
		archived: snapshot.archived ?? [],
		carryAnswer() {
			if (this.lastAnswer || this.writtenPaths.length > 0 || this.leftoverTodos.length > 0) {
				return { answer: this.lastAnswer, written: this.writtenPaths, hashes: this.resultHashes, leftover: this.leftoverTodos };
			}
			const archived = [...this.archived].reverse().find(item => item.lastAnswer || (item.writtenPaths?.length ?? 0) > 0 || (item.leftoverTodos?.length ?? 0) > 0);
			return {
				answer: archived?.lastAnswer ?? '',
				written: archived?.writtenPaths ?? [],
				hashes: archived?.resultHashes ?? [],
				leftover: archived?.leftoverTodos ?? [],
			};
		},
	};
	return state.carryAnswer();
}

export function carryFromTask(task: TaskState): ReturnType<TaskState['carryAnswer']> {
	return task.carryAnswer();
}
