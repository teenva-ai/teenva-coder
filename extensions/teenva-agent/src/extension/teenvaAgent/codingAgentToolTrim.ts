/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { needsBrowserTools } from '../../../../../teenva-agent/src/browser-need.ts';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { preloadedTools } from '../../../../../teenva-agent/src/stable-prompt.ts';
import { classifyTask, promptTrimEnabled, TrimSessionMemo, type TaskSize } from '../../../../../teenva-agent/src/prompt-trim.ts';

/**
 * Fewer tool schemas per request: less prompt for the model to read on every round, and fewer wrong-tool
 * choices. Two rules, both about what the task cannot need:
 *  - Ask and Plan only read, so they do not get the tools that write files or run commands.
 *  - Tools for a surface the request never mentions (browser, notebooks)
 *    are left out. Say "notebook" or "browser" in the request and they are back.
 *  - A small, narrow task (see `classifyTask`: a fix, a rename, a named file) also loses the tools made for
 *    wide work: the search/explore/execution subagents, agent switching and the session history query,
 *    plus image viewing and web page fetching unless the request mentions them. About 2,000 of the roughly
 *    14,000 tool-schema tokens. Open-ended, long or unclear requests keep every tool.
 * Pure (names in, names out), so it is covered by a plain unit test.
 */

export interface TrimContext {
	/** The chat mode name from the editor. */
	modeName?: string;
	/** The user's request text. */
	prompt?: string;
	/** `small` also drops the wide-work tools. Use {@link toolTaskSize} to get it. */
	taskSize?: TaskSize;
}

export interface TrimResult<T> {
	tools: T[];
	dropped: string[];
}

const WRITE_TOOLS = new Set([
	'apply_patch',
	'insert_edit_into_file',
	'create_file',
	'create_directory',
	'replace_string_in_file',
	'multi_replace_string_in_file',
	'edit_notebook_file',
	'create_new_jupyter_notebook',
	'run_notebook_cell',
	'run_in_terminal',
	'send_to_terminal',
	'kill_terminal',
	'create_and_run_task',
	'run_task',
	'runTests',
	'run_tests',
	'vscode_renameSymbol',
	'execution_subagent',
	'edit_files',
	'task_complete',
	'copilot_applyPatch',
	'copilot_insertEdit',
	'copilot_createFile',
	'copilot_replaceString',
	'copilot_multiReplaceString',
	'copilot_editNotebook',
	'copilot_runNotebookCell',
	'copilot_createNewJupyterNotebook',
	'copilot_createDirectory',
	'copilot_editFiles',
]);

const WRITE_TOOLS_LOWER = new Set([...WRITE_TOOLS].map(name => name.toLowerCase()));

/** True when this tool writes files, runs a mutating command, or otherwise changes the workspace. */
export function isCodingAgentWriteTool(name: string): boolean {
	return WRITE_TOOLS.has(name) || WRITE_TOOLS_LOWER.has(name.trim().toLowerCase());
}

/** Ask and Plan must not run a write tool even if one slipped into the request. */
export function codingAgentReadOnlyBlock(modeName: string | undefined, toolName: string): string | undefined {
	const mode = agentModeFromChatMode(modeName);
	if ((mode === 'ask' || mode === 'plan') && isCodingAgentWriteTool(toolName)) {
		return `${toolName} is not available in ${mode} mode. ${mode === 'ask' ? 'Ask only reads and searches.' : 'Plan only researches and writes a plan. Switch to Agent to implement.'}`;
	}
	return undefined;
}

const BROWSER_TOOLS = new Set([
	'open_browser_page', 'click_element', 'screenshot_page', 'navigate_page', 'read_page',
	'hover_element', 'drag_element', 'type_in_page', 'handle_dialog', 'run_playwright_code',
]);

const NOTEBOOK_TOOLS = new Set([
	'edit_notebook_file', 'create_new_jupyter_notebook', 'run_notebook_cell', 'copilot_getNotebookSummary', 'read_notebook_cell_output',
]);

/** Tools made for wide work. A narrow change does not need them. */
const SMALL_TASK_DROP = new Set([
	'search_subagent', 'explore_subagent', 'execution_subagent', 'switch_agent',
]);
const IMAGE_TOOLS = new Set(['view_image']);
const WEB_TOOLS = new Set(['fetch_webpage']);

const MENTIONS = {
	delegation: /\b(sub-?agents?|agents?|delegate|parallel|history|previous session|earlier session)\b/i,
	image: /\b(image|images|picture|screenshot|png|jpe?g|gif|svg|webp|diagram|mockup|figma)\b/i,
	web: /\b(url|docs?|documentation|website|web ?page|fetch|link)\b|https?:|www\./i,
	notebook: /\b(notebook|jupyter|ipynb|cell)\b/i,
};

export function trimCodingAgentTools<T extends { name: string }>(tools: readonly T[], context: TrimContext): TrimResult<T> {
	const prompt = context.prompt ?? '';
	const mode = agentModeFromChatMode(context.modeName);
	const dropSets: Array<Set<string>> = [];
	if (mode === 'ask' || mode === 'plan') {
		dropSets.push(WRITE_TOOLS);
	}
	if (!needsBrowserTools(prompt)) {
		dropSets.push(BROWSER_TOOLS);
	}
	if (!MENTIONS.notebook.test(prompt)) {
		dropSets.push(NOTEBOOK_TOOLS);
	}
	if (context.taskSize === 'small') {
		if (!MENTIONS.delegation.test(prompt)) {
			dropSets.push(SMALL_TASK_DROP);
		}
		if (!MENTIONS.image.test(prompt)) {
			dropSets.push(IMAGE_TOOLS);
		}
		if (!MENTIONS.web.test(prompt)) {
			dropSets.push(WEB_TOOLS);
		}
	}
	const kept: T[] = [];
	const dropped: string[] = [];
	for (const tool of tools) {
		if (dropSets.some(set => set.has(tool.name))) {
			dropped.push(tool.name);
		} else {
			kept.push(tool);
		}
	}
	return { tools: kept, dropped };
}

const sizeMemo = new TrimSessionMemo();

/**
 * Whether this request is a small task, pinned per conversation so the tool list (part of the cached prompt
 * prefix) does not flip between turns. One full request makes the rest of the conversation full.
 * Always `full` when `TEENVA_PROMPT_TRIM=0`.
 */
export function toolTaskSize(context: TrimContext & { sessionKey?: string }, env: Record<string, string | undefined> = process.env): TaskSize {
	if (!promptTrimEnabled(env)) {
		return 'full';
	}
	const query = context.prompt ?? '';
	const classification = classifyTask({ query, modeName: context.modeName });
	return sizeMemo.resolve(context.sessionKey, classification, query).size;
}

/** For tests. */
export function resetToolTaskSizeMemo(): void {
	sizeMemo.clear();
}

export const LOAD_TOOLS_NAME = 'load_tools';

/** Tools sent with every request. The others wait until the model loads them. */
const CORE_TOOLS = new Set([
	'read_file', 'grep_search', 'file_search', 'list_dir', 'explore_code', 'find_references', 'runTests', 'run_tests',
	'replace_string_in_file', 'multi_replace_string_in_file', 'apply_patch', 'insert_edit_into_file', 'edit_files',
	'create_file', 'create_directory', 'run_in_terminal', 'get_terminal_output', 'manage_todo_list', 'get_errors',
	'read_cached_output', 'remember_task', 'best_practices',
	// The system prompt and the chat modes point at these.
	'skill', 'task_complete', 'vscode_askQuestions', 'vscode_reviewPlan', 'switch_agent',
]);

/** Tools that are loaded for one turn. */
export class CoreToolSet {
	private readonly loaded = new Set<string>();
	private hidden: string[] = [];
	private preloaded: { readonly prompt: string; readonly tools: ReadonlySet<string> } | undefined;
	private fresh: string[] = [];

	isHidden(name: string): boolean {
		return this.hidden.includes(name);
	}

	/** Tools loaded since the last call. */
	takeLoaded(): string[] {
		const fresh = this.fresh;
		this.fresh = [];
		return fresh;
	}

	/** The core tools, the loaded ones and `load_tools` for the rest. */
	select<T extends { name: string; description: string; inputSchema?: unknown }>(tools: readonly T[], context: { prompt?: string; used?: Iterable<string> } = {}): Array<T | LoadToolsDefinition> {
		const prompt = context.prompt ?? '';
		for (const name of context.used ?? []) {
			this.loaded.add(name);
		}
		if (this.preloaded?.prompt !== prompt) {
			this.preloaded = { prompt, tools: preloadedTools(prompt) };
		}
		const preloaded = this.preloaded.tools;
		const wanted = (name: string) => CORE_TOOLS.has(name) || this.loaded.has(name) || preloaded.has(name)
			|| (BROWSER_TOOLS.has(name) && needsBrowserTools(prompt))
			|| (NOTEBOOK_TOOLS.has(name) && MENTIONS.notebook.test(prompt))
			|| (WEB_TOOLS.has(name) && /https?:|www\./i.test(prompt))
			|| (name === 'runSubagent' && /\bsub-?agents?\b/i.test(prompt))
			|| (name === 'memory' && /\b(?:remember|memory|forget)\b/i.test(prompt))
			|| ((name === 'find_components' || name === 'ui_lint') && /\b(?:ui|page|component|button|form|layout|screen|css|frontend)\b/i.test(prompt))
			|| (name === 'web_search' && /https?:|www\.|\b(?:internet|online|web search)\b/i.test(prompt))
			|| (name.length > 6 && name.includes('_') && prompt.includes(name));
		const shown = tools.filter(tool => wanted(tool.name));
		this.hidden = tools.filter(tool => !wanted(tool.name)).map(tool => tool.name);
		if (this.hidden.length < 4) {
			this.hidden = [];
			return [...tools];
		}
		return [...shown, {
			name: LOAD_TOOLS_NAME,
			description: `Load more tools for this turn. They can be called from the next step on. Available: ${this.hidden.join(', ')}.`,
			inputSchema: {
				type: 'object',
				properties: { names: { type: 'array', items: { type: 'string' }, description: 'Names of the tools to load.' } },
				required: ['names'],
			},
		}];
	}

	load(args: string): string {
		let names: unknown;
		try {
			names = (JSON.parse(args) as { names?: unknown }).names;
		} catch {
			names = undefined;
		}
		const list = (typeof names === 'string' ? names.split(/[\s,]+/) : Array.isArray(names) ? names : []).filter((name): name is string => typeof name === 'string' && name.length > 0);
		const found = list.filter(name => this.hidden.includes(name) || this.loaded.has(name));
		this.fresh.push(...found.filter(name => !this.loaded.has(name)));
		found.forEach(name => this.loaded.add(name));
		const missing = list.filter(name => !found.includes(name));
		return [
			found.length ? `Loaded: ${found.join(', ')}. Call them now.` : 'No tool was loaded.',
			missing.length ? `Unknown: ${missing.join(', ')}.` : '',
		].filter(Boolean).join(' ');
	}
}

export interface LoadToolsDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
}
