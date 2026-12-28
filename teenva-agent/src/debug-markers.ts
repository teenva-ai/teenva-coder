import path from 'node:path';
import type { Message } from './types.ts';

/** The word that marks a temporary log line of Debug mode. */
const MARKER = 'TEENVA_DEBUG';
type Files = ReadonlyArray<{ path: string; content: string }>;

const count = (text: string) => text.split(MARKER).length - 1;

/** How often each file has the marker now. Taken at the start of a Debug run. */
export function debugMarkers(files: Files): Map<string, number> {
	return new Map(files.filter(file => file.content.includes(MARKER)).map(file => [file.path, count(file.content)]));
}

/** What earlier messages of the conversation wrote with the marker in it, so logs from an earlier turn still count. */
function markedByConversation(messages: readonly Message[]): string {
	return messages.flatMap(message => message.toolCalls ?? []).map(call => JSON.stringify(call.input ?? '')).filter(text => text.includes(MARKER)).join('\n');
}

/**
 * A file with a temporary log that this conversation added, or undefined. Files that already had the word are left alone:
 * a project can use it in its own text, and an agent that must remove it there starts to rewrite unrelated files.
 */
export function leftoverDebugFile(files: Files, atStart: ReadonlyMap<string, number>, earlier: readonly Message[]): string | undefined {
	const written = markedByConversation(earlier);
	return files.find(file => file.content.includes(MARKER)
		&& (count(file.content) > (atStart.get(file.path) ?? 0) || written.includes(path.basename(file.path))))?.path;
}
