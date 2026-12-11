import path from 'node:path';
import type { TeenvaHost } from './types.ts';

export const MEMORY_PATH = '.teenva/memories.md';
export const MEMORY_LINE_CAP = 200;

export async function readMemories(host: TeenvaHost): Promise<string | undefined> {
	const resolved = path.resolve(host.workspaceRoot, MEMORY_PATH);
	const relative = path.relative(host.workspaceRoot, resolved);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	if (!(await host.fileExists(resolved))) {
		return undefined;
	}
	const text = await host.readFile(resolved);
	const lines = text.split('\n').slice(0, MEMORY_LINE_CAP);
	return lines.join('\n').trim() || undefined;
}

/** A memory is one durable fact. A checklist stays in todo_write. */
export function memoryRejection(fact: string): string | undefined {
	const text = fact.trim();
	if (!text) {
		return 'remember requires a fact';
	}
	if (text.includes('\n')) {
		return 'remember stores one fact. A task list belongs in todo_write.';
	}
	if (/^\s*(?:[-*]\s+\[[ xX]\]|TODO\b|\d+\.)/.test(text)) {
		return 'remember stores a durable fact. A task list belongs in todo_write.';
	}
	return undefined;
}

export function appendMemory(existing: string, fact: string): { text: string } | { error: string } {
	const rejected = memoryRejection(fact);
	if (rejected) {
		return { error: rejected };
	}
	const lines = existing.trim().length > 0 ? existing.replace(/\n$/, '').split('\n') : [];
	if (lines.length >= MEMORY_LINE_CAP) {
		return { error: `memories.md is at its ${MEMORY_LINE_CAP} line cap. Delete a line before adding one.` };
	}
	lines.push(fact.trim());
	return { text: `${lines.join('\n')}\n` };
}
