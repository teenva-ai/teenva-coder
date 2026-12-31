import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
	activityDraft,
	asksHowWorkWasDone,
	asksToContinue,
	carryFromSnapshot,
	fileHash,
	formatCarryOver,
	readActivityLog,
	validityOf,
	workspaceSessionsDir,
} from '../../../../../teenva-agent/src/index.ts';
import type { TaskSnapshot } from '../../../../../teenva-agent/src/agent-memory/task-state.ts';

function snapshotFile(root: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(root), `${sessionId.replace(/[^\w.-]/g, '_')}.task.json`);
}

async function currentHashes(root: string, paths: readonly string[]): Promise<Map<string, string | undefined>> {
	const out = new Map<string, string | undefined>();
	for (const file of paths) {
		try {
			out.set(file, fileHash(await readFile(path.join(root, file), 'utf8')));
		} catch {
			out.set(file, undefined);
		}
	}
	return out;
}

/** Carry-over and, when asked, the steps draft for this chat. Empty when there is nothing to show. */
export async function teenvaCarryOverText(root: string | undefined, sessionId: string | undefined, query: string | undefined): Promise<string> {
	if (!root || !sessionId) {
		return '';
	}
	const parts: string[] = [];
	try {
		const snapshot = JSON.parse(await readFile(snapshotFile(root, sessionId), 'utf8')) as Partial<TaskSnapshot>;
		const carried = carryFromSnapshot(snapshot);
		const validity = validityOf(carried.hashes, await currentHashes(root, carried.hashes.map(item => item.path)));
		const block = formatCarryOver({
			answer: carried.answer,
			written: carried.written,
			valid: validity.valid,
			stale: validity.stale,
			leftover: carried.leftover,
			resumeLeftover: asksToContinue(query),
		});
		if (block) {
			parts.push(block);
		}
	} catch {
		// A new chat has no snapshot.
	}
	if (asksHowWorkWasDone(query)) {
		const draft = activityDraft(await readActivityLog(root, sessionId));
		if (draft) {
			parts.push(draft, 'Add only the reasons behind the main choices. The steps above come from the log.');
		}
	}
	return parts.join('\n\n');
}
