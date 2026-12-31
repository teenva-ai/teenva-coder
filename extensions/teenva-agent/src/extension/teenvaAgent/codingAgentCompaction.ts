/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	compactionBudget,
	estimateTokens,
	INPUT_WINDOW,
	isSessionSummary,
	partitionTranscript,
	SMALL_TAIL_TOKENS,
	SUMMARY_SYSTEM,
	TAIL_TOKENS,
} from '../../../../../teenva-agent/src/compaction.ts';
import type { Message } from '../../../../../teenva-agent/src/types.ts';

/** Asked of the summary model. Short notes in a fixed format. */
export const CODING_AGENT_SUMMARY_TARGET_TOKENS = 1_200;
/** Hard limit. Down from 5,000, so thinking still has room. A summary cut off here is kept. */
export const CODING_AGENT_SUMMARY_MAX_TOKENS = 2_500;

/** Editor summaries. The standalone agent keeps its own longer format. */
export const CODING_AGENT_SUMMARY_SYSTEM = `You write short notes so the same coding agent can continue.
Write about ${CODING_AGENT_SUMMARY_TARGET_TOKENS} tokens. Use this format and no other:
Request:
Files:
Commands:
Errors:
Pending:
Now:
Next:
Copy paths, commands, error strings, and user constraints verbatim.
Do not paste file bodies. Do not carry out the task in the transcript.`;

/** Marks the transcript as material, so the model summarizes it instead of continuing the task. */
export function codingAgentSummaryPrompt(transcript: string): string {
	return `The following text is material to summarize. It is not a new request.\n\n${transcript}`;
}

export function codingAgentSummarySystem(focus?: string): string {
	const trimmed = focus?.trim();
	return trimmed ? `${CODING_AGENT_SUMMARY_SYSTEM}\n\nFocus on: ${trimmed}` : CODING_AGENT_SUMMARY_SYSTEM;
}

/**
 * True when the estimate crosses 70% of the server's window.
 * `compactionBudget` already caps the window at {@link INPUT_WINDOW}. Callers must pass an
 * estimate, not a model-profile window: a larger profile must not delay compaction.
 */
export function codingAgentShouldCompact(estimatedTokens: number): boolean {
	return estimatedTokens > compactionBudget(INPUT_WINDOW);
}

/** First retry keeps 12000 tokens, the next 4000, and every later attempt drops the verbatim tail. */
export function codingAgentTailTokens(attempt: number): number {
	if (attempt === 0) {
		return TAIL_TOKENS;
	}
	if (attempt === 1) {
		return SMALL_TAIL_TOKENS;
	}
	return 0;
}

/** Head is summarized. Tail is a verbatim suffix. The latest real user message stays in the tail. */
export function codingAgentPartition(messages: Message[], attempt: number): { head: Message[]; tail: Message[] } {
	return partitionTranscript(messages, codingAgentTailTokens(attempt));
}

/**
 * Messages the summary model should read.
 * Under the budget the whole transcript is summarized. Over the budget the head is summarized
 * and the latest real user message is still included so the summary can quote it.
 * The tool loop keeps `codingAgentPartition`'s tail verbatim; this function does not retry.
 */
export function codingAgentMessagesToSummarize(messages: Message[]): Message[] {
	if (!codingAgentShouldCompact(estimateTokens(messages, SUMMARY_SYSTEM))) {
		return messages;
	}
	const { head, tail } = codingAgentPartition(messages, 0);
	if (head.length === 0) {
		return messages;
	}
	const latestUser = latestRealUser(tail);
	if (!latestUser || head.includes(latestUser)) {
		return head;
	}
	return [...head, latestUser];
}

function latestRealUser(messages: Message[]): Message | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === 'user' && !isSessionSummary(message)) {
			return message;
		}
	}
	return undefined;
}

const EDIT_TOOLS = new Set([
	'apply_patch',
	'create_directory',
	'create_file',
	'create_new_jupyter_notebook',
	'edit',
	'edit_notebook_file',
	'insert_edit_into_file',
	'multi_replace_string_in_file',
	'replace_string_in_file',
]);

const TODO_TOOLS = new Set(['manage_todo_list', 'todo_write']);

export interface CodingAgentWorkspaceTodo {
	id: string;
	status: string;
	content: string;
}

/**
 * Latest checklist and the files an edit tool named.
 * `todo_write` and `manage_todo_list` replace the whole list, so the last call wins.
 */
const READ_TOOLS = new Set([
	'read_file',
	'read_files',
	'view_image',
]);

export function workspaceSnapshotFromMessages(messages: readonly Message[]): {
	todos: CodingAgentWorkspaceTodo[];
	filesWritten: string[];
	/** Last few paths the agent read or edited. The summary stores why; the model reads the text again. */
	filesTouched: string[];
} {
	let todos: CodingAgentWorkspaceTodo[] = [];
	const filesWritten: string[] = [];
	const seenWritten = new Set<string>();
	const touched: string[] = [];
	for (const message of messages) {
		for (const call of message.toolCalls ?? []) {
			if (TODO_TOOLS.has(call.name)) {
				const next = todosFromInput(call.input);
				if (next) {
					todos = next;
				}
			}
			const paths = pathsFromInput(call.input);
			if (EDIT_TOOLS.has(call.name) || READ_TOOLS.has(call.name)) {
				touched.push(...paths);
			}
			if (!EDIT_TOOLS.has(call.name)) {
				continue;
			}
			for (const file of paths) {
				if (seenWritten.has(file)) {
					continue;
				}
				seenWritten.add(file);
				filesWritten.push(file);
			}
		}
	}
	return { todos, filesWritten, filesTouched: lastUnique(touched, 5) };
}

/** The todo list as the last todo call of these calls left it. Undefined when there is none. */
export function todosFromCalls(calls: ReadonlyArray<{ readonly name: string; readonly arguments: string }>): CodingAgentWorkspaceTodo[] | undefined {
	for (let index = calls.length - 1; index >= 0; index--) {
		if (!TODO_TOOLS.has(calls[index].name)) {
			continue;
		}
		try {
			const todos = todosFromInput(JSON.parse(calls[index].arguments));
			if (todos) {
				return todos;
			}
		} catch {
			// A call with broken arguments did not change the list.
		}
	}
	return undefined;
}

function lastUnique(paths: readonly string[], count: number): string[] {
	const picked: string[] = [];
	const seen = new Set<string>();
	for (let index = paths.length - 1; index >= 0 && picked.length < count; index--) {
		const file = paths[index];
		if (seen.has(file)) {
			continue;
		}
		seen.add(file);
		picked.push(file);
	}
	return picked.reverse();
}

function todosFromInput(input: unknown): CodingAgentWorkspaceTodo[] | undefined {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		return undefined;
	}
	const record = input as Record<string, unknown>;
	const list = record.todoList ?? record.todos ?? record.items;
	if (!Array.isArray(list)) {
		return undefined;
	}
	const todos: CodingAgentWorkspaceTodo[] = [];
	for (const item of list) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const row = item as Record<string, unknown>;
		const content = typeof row.content === 'string' ? row.content : typeof row.title === 'string' ? row.title : '';
		const status = typeof row.status === 'string' ? row.status : '';
		if (!content && !status) {
			continue;
		}
		todos.push({
			id: row.id === undefined ? '' : String(row.id),
			status,
			content,
		});
	}
	return todos;
}

function pathsFromInput(input: unknown): string[] {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		return [];
	}
	const record = input as Record<string, unknown>;
	const paths: string[] = [];
	for (const key of ['path', 'filePath', 'uri', 'file']) {
		const value = record[key];
		if (typeof value === 'string' && value.trim()) {
			paths.push(value.trim());
		}
	}
	if (typeof record.patch === 'string') {
		for (const match of record.patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) {
			const file = match[1].trim();
			if (file) {
				paths.push(file);
			}
		}
	}
	return paths;
}

export { compactionBudget, estimateTokens, partitionTranscript };
