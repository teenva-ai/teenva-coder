/**
 * Caps on one model reply: identical reads, how many reads run, and how long thinking may be.
 * Pure, so a unit test covers the same rules the editor enforces on the stream.
 */

import { toolCallSignature } from './loop-detection.ts';
import { canonicalToolName } from './verification.ts';
import { isResearchSubagent } from './subagent-budget.ts';

/** The fourth identical read or search in one reply is a loop. */
export const IDENTICAL_READ_LIMIT = 4;
/** One reply may run this many read and search calls. The rest are skipped. */
export const READ_SEARCH_PER_REPLY = 12;
/** About 3,000 tokens. */
export const THINKING_CAP_CHARS = 12_000;
/** One retry after a cap cut, then the turn ends. */
export const CAP_RETRIES = 1;

const SEARCH = new Set(['grep_search', 'semantic_search', 'file_search', 'search', 'search_workspace_symbols', 'explore_code', 'find_references', 'go_to_definition', 'vscode_listCodeUsages', 'list_dir']);

export function isReadOrSearchTool(name: string): boolean {
	const bare = canonicalToolName(name);
	return bare === 'read_file' || bare === 'read_files' || SEARCH.has(bare);
}

export interface ReplyCall {
	readonly name: string;
	readonly input: unknown;
}

/** Four identical read or search calls in one reply. File content keeps its own, looser limit. */
export function identicalReadSearch(calls: readonly ReplyCall[]): { readonly times: number; readonly what: string } | undefined {
	const seen = new Map<string, number>();
	for (const call of calls) {
		if (!isReadOrSearchTool(call.name)) {
			continue;
		}
		const key = `${canonicalToolName(call.name)} ${toolCallSignature(call.input)}`;
		const times = (seen.get(key) ?? 0) + 1;
		seen.set(key, times);
		if (times >= IDENTICAL_READ_LIMIT) {
			return { times, what: `${call.name} ${toolCallSignature(call.input).slice(0, 80)}` };
		}
	}
	return undefined;
}

/** How many of these calls are past the per-reply read and search cap. */
export function readSearchOverflow(calls: readonly { readonly name: string }[]): number {
	const count = calls.filter(call => isReadOrSearchTool(call.name)).length;
	return Math.max(0, count - READ_SEARCH_PER_REPLY);
}

export const READ_SEARCH_SKIPPED = `This reply already ran ${READ_SEARCH_PER_REPLY} read and search calls. This call was skipped. Use what you have, or ask again in the next reply.`;

export type CapKind = 'thinking' | 'read-input';

/** Ask and research subagents cap thinking. Agent mode caps only read and search input. */
export function replyCapKind(input: { mode?: string; role?: string; subAgentName?: string }): CapKind | undefined {
	const mode = (input.mode ?? '').trim().toLowerCase();
	if (mode === 'ask') {
		return 'thinking';
	}
	if (input.role === 'subagent' && isResearchSubagent('sub', input.subAgentName)) {
		return 'thinking';
	}
	if (mode === 'agent' || mode === '' || mode === 'edit') {
		return 'read-input';
	}
	return undefined;
}

export function overThinkingCap(chars: number): boolean {
	return chars >= THINKING_CAP_CHARS;
}

export function thinkingCapNudge(kind: CapKind): string {
	return kind === 'thinking'
		? 'Your reply was stopped because the thinking ran too long. Give the answer, or make one short next step.'
		: 'Your reply was stopped because a read or search input ran too long. Ask for one file or one search, then continue.';
}

export function thinkingCapStop(): string {
	return 'I stopped here because the model kept going past the thinking limit after it was told about it. Try again with a smaller request.';
}
