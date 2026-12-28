/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { browserChatToolReferenceNames } from '../../../browserView/common/browserChatToolReferenceNames.js';
import type { ToolKind } from '../../common/meta/agentToolCallMeta.js';
import type { ToolDefinition } from '../../common/state/protocol/state.js';

/** How a tool call looks in the chat. */
export interface ITeenvaToolLabel {
	readonly displayName: string;
	readonly running: string;
	readonly done: string;
	readonly input?: string;
	readonly kind?: ToolKind;
}

/** Tools that the chat shows in another way: the closing text, the plan and the questions have their own place. */
export const HIDDEN_TOOLS: ReadonlySet<string> = new Set(['finish', 'present_plan', 'ask_user']);

/** Names our agent's own tools have; safe to report as they are. */
export const TEENVA_TOOL_NAMES: readonly string[] = ['run_terminal', 'read_file', 'read_files', 'search', 'edit', 'delete_file', 'task', 'todo_write', 'run_tests', 'finish', 'present_plan', 'ask_user'];

const BROWSER_TOOLS: ReadonlySet<string> = new Set<string>([...browserChatToolReferenceNames, 'list_browser_pages']);

/** Editor tools the agent has no equivalent for. It brings its own tools for files, search, commands and git. */
const EDITOR_TOOLS: ReadonlySet<string> = new Set(['runTests', 'testFailure', 'problems', 'usages']);
const AUTOMATION_TOOLS: ReadonlySet<string> = new Set(['listAutomations', 'configureAutomation', 'runAutomation', 'deleteAutomation']);
const AUTOMATION_WORDS = /\b(automations?|schedul\w*|recurring|every (?:day|week|hour|morning|night|month)|daily|weekly|hourly)\b/i;

export function isBrowserTool(name: string): boolean {
	return BROWSER_TOOLS.has(name);
}

/** Picks the window's tools that help with this chat, so the model does not read dozens of tools it will not use. */
export function pickClientTools(tools: readonly ToolDefinition[], userTexts: readonly string[], needsBrowserTools: (text: string) => boolean): ToolDefinition[] {
	const browser = userTexts.some(needsBrowserTools);
	const automation = userTexts.some(text => AUTOMATION_WORDS.test(text));
	return tools.filter(tool => /^[\w-]{1,64}$/.test(tool.name)
		&& (EDITOR_TOOLS.has(tool.name) || (browser && isBrowserTool(tool.name)) || (automation && AUTOMATION_TOOLS.has(tool.name))));
}

function record(input: unknown): Record<string, unknown> {
	return input && typeof input === 'object' ? input as Record<string, unknown> : {};
}

function text(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

function shorten(value: string, max = 80): string {
	const line = value.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max)}…` : line;
}

export function describeTool(name: string, rawInput: unknown, title?: string): ITeenvaToolLabel {
	const input = record(rawInput);
	const path = text(input.path);
	switch (name) {
		case 'run_terminal':
			return {
				displayName: localize('teenva.tool.terminal', "Run Command"),
				running: localize('teenva.tool.terminal.running', "Running command"),
				done: localize('teenva.tool.terminal.done', "Ran command"),
				input: text(input.command),
				kind: 'terminal',
			};
		case 'read_file':
		case 'read_files': {
			const files = Array.isArray(input.files) ? input.files.map(file => typeof file === 'string' ? file : text(record(file).path)).filter(Boolean) : [path].filter(Boolean);
			const names = shorten(files.join(', '), 120);
			return {
				displayName: localize('teenva.tool.read', "Read Files"),
				running: localize('teenva.tool.read.running', "Reading {0}", names),
				done: localize('teenva.tool.read.done', "Read {0}", names),
				kind: 'read',
			};
		}
		case 'search': {
			const query = shorten(text(input.query) || text(input.pattern));
			return {
				displayName: localize('teenva.tool.search', "Search"),
				running: localize('teenva.tool.search.running', "Searching for {0}", query),
				done: localize('teenva.tool.search.done', "Searched for {0}", query),
				kind: 'search',
			};
		}
		case 'edit':
			return {
				displayName: localize('teenva.tool.edit', "Edit File"),
				running: localize('teenva.tool.edit.running', "Editing {0}", path),
				done: localize('teenva.tool.edit.done', "Edited {0}", path),
			};
		case 'delete_file':
			return {
				displayName: localize('teenva.tool.delete', "Delete File"),
				running: localize('teenva.tool.delete.running', "Deleting {0}", path),
				done: localize('teenva.tool.delete.done', "Deleted {0}", path),
			};
		case 'task': {
			const task = shorten(text(input.description) || text(input.prompt));
			return {
				displayName: localize('teenva.tool.task', "Helper Agent"),
				running: localize('teenva.tool.task.running', "Helper is working: {0}", task),
				done: localize('teenva.tool.task.done', "Helper finished: {0}", task),
			};
		}
		case 'todo_write':
			return {
				displayName: localize('teenva.tool.todo', "To-do List"),
				running: localize('teenva.tool.todo.running', "Updating the to-do list"),
				done: localize('teenva.tool.todo.done', "Updated the to-do list"),
			};
		case 'run_tests':
			return {
				displayName: localize('teenva.tool.tests', "Run Tests"),
				running: localize('teenva.tool.tests.running', "Running tests"),
				done: localize('teenva.tool.tests.done', "Ran tests"),
			};
	}
	const label = title || name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, first => first.toUpperCase());
	return {
		displayName: label,
		running: label,
		done: label,
		input: Object.keys(input).length > 0 ? JSON.stringify(input, undefined, 2) : undefined,
	};
}
