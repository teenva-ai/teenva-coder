import { estimateTokens } from '../code-index/context-pack.ts';
import type { Message, ToolCall } from '../types.ts';
import { canonicalToolName } from '../verification.ts';
import { errorLines, pathsIn, type TaskState } from './task-state.ts';
import { asRecord, clip, rangeText, relativePath, str } from './text.ts';

export const CLEAR_AT = 0.8;
/** Clearing costs one full reprocessing of the prompt, so it has to free at least this share of the budget. */
export const MIN_CLEAR_SHARE = 0.2;

/** The fewest tokens a batch of clearing has to free. */
export function minClearTokens(budget: number): number {
	return Math.ceil(budget * MIN_CLEAR_SHARE);
}
const KEEP_STEPS = 3;
const MIN_CLEAR_CHARS = 600;

const SEARCHES = new Set(['grep_search', 'semantic_search', 'file_search', 'list_dir', 'search', 'search_workspace_symbols', 'explore_code', 'find_references', 'vscode_listCodeUsages', 'get_symbol_outline', 'dependency_graph', 'call_graph', 'repo_intel']);
const TERMINALS = new Set(['run_in_terminal', 'run_terminal', 'runTests', 'run_tests', 'run_task', 'get_terminal_output']);

export interface Clearing {
	/** Replacement text per tool call id. */
	results: Map<string, string>;
	/** Assistant steps, by their first tool call id, whose reasoning can go. */
	reasoning: Set<string>;
	savedTokens: number;
}

export function clearedText(call: ToolCall, output: string, task: TaskState, root: string): string | undefined {
	const input = asRecord(call.input);
	const name = canonicalToolName(call.name);
	if (name === 'read_file' || name === 'read_files') {
		const entry = task.reads.byCall(call.id);
		const file = str(input.filePath) ?? str(input.path);
		const path = entry?.path ?? (file ? relativePath(root, file) ?? file : 'file');
		const known = task.findingsFor(path).at(-1);
		const where = entry?.ranges.length ? ` ${rangeText(entry.ranges)}` : '';
		return `[read ${path}${where}, cleared.${known ? ` Known: ${known.text}` : ''} Call read_file again if you need the lines.]`;
	}
	if (SEARCHES.has(name)) {
		const query = str(input.query) ?? str(input.question) ?? str(input.symbol) ?? str(input.name) ?? str(input.path) ?? str(input.filePath) ?? '';
		const files = pathsIn(output).slice(0, 8).map(file => relativePath(root, file) ?? file);
		return `[${call.name} ${clip(query, 80)}, cleared.${files.length ? ` Found: ${files.join(', ')}` : ''}]`;
	}
	if (TERMINALS.has(name)) {
		const command = clip(str(input.command) ?? call.name, 160);
		const exit = /exit(?:ed with)?(?: code| status)?:?\s*(-?\d+)/i.exec(output)?.[1];
		const errors = errorLines(output).slice(0, 4).map(line => clip(line, 200));
		return [`[${command}${exit !== undefined ? `, exit ${exit}` : ''}, output cleared]`, ...errors].join('\n');
	}
	return undefined;
}

/** Picks the old tool results to replace with short references. */
export function planClearing(messages: readonly Message[], task: TaskState, root: string, already: ReadonlySet<string> = new Set()): Clearing {
	const steps = messages.filter(message => message.role === 'assistant' && message.toolCalls?.length);
	const results = new Map<string, string>();
	const reasoning = new Set<string>();
	let savedTokens = 0;
	const old = steps.slice(0, Math.max(0, steps.length - KEEP_STEPS));
	const outputs = new Map(messages.filter(message => message.role === 'tool' && message.toolCallId).map(message => [message.toolCallId!, message.content]));
	const keep = new Set(task.reads.recentPaths(2));
	const now = task.currentStep?.text.toLowerCase() ?? '';
	if (now) {
		for (const path of task.reads.recentPaths(8)) {
			const base = (path.split('/').at(-1) ?? '').replace(/\..*$/, '').toLowerCase();
			if (base.length > 3 && now.includes(base)) {
				keep.add(path);
			}
		}
	}
	for (const step of old) {
		const calls = step.toolCalls!;
		reasoning.add(calls[0].id);
		for (const call of calls) {
			const output = outputs.get(call.id);
			if (output === undefined || output.length < MIN_CLEAR_CHARS || already.has(call.id)) {
				continue;
			}
			const entry = task.reads.byCall(call.id);
			// The latest read of the files being worked on stays.
			if (entry && keep.has(entry.path) && task.reads.of(entry.path).filter(item => item.callId).at(-1) === entry) {
				continue;
			}
			const text = clearedText(call, output, task, root);
			if (text && text.length < output.length) {
				results.set(call.id, text);
				savedTokens += estimateTokens(output) - estimateTokens(text);
			}
		}
	}
	return { results, reasoning, savedTokens };
}
