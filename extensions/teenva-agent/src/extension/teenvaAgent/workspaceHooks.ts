/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import path from 'node:path';
import * as vscode from 'vscode';
import { interpretHookStdout, type HookDecision, type HookEvent, type HookHandler, type HookRequest } from '../../../../../teenva-agent/src/index.ts';

const HOOK_TIMEOUT_MS = 5_000;

const EVENT_NAMES: Record<string, HookEvent> = {
	agent_start: 'agent_start',
	TaskStart: 'agent_start',
	agent_end: 'agent_end',
	TaskComplete: 'agent_end',
	agent_abort: 'agent_abort',
	TaskCancel: 'agent_abort',
	agent_error: 'agent_error',
	TaskError: 'agent_error',
	prompt_submit: 'prompt_submit',
	UserPromptSubmit: 'prompt_submit',
	tool_call: 'tool_call',
	PreToolUse: 'tool_call',
	tool_result: 'tool_result',
	PostToolUse: 'tool_result',
	pre_compact: 'pre_compact',
	PreCompact: 'pre_compact',
	beforeReadFile: 'beforeReadFile',
	afterFileEdit: 'afterFileEdit',
	subagentStart: 'subagentStart',
	subagentStop: 'subagentStop',
	beforeTabFileRead: 'beforeTabFileRead',
	afterTabFileEdit: 'afterTabFileEdit',
};

interface HookEntry {
	event: HookEvent;
	command: string;
	failClosed: boolean;
	matcher?: string;
}

/** Loads `.teenva/hooks`, `.teenva/hooks.json`, and `.cursor/hooks.json`. No hooks means no handler. */
export async function createWorkspaceHook(root: string): Promise<HookHandler | undefined> {
	const entries = [
		...await readHookConfig(root, path.join(root, '.teenva', 'hooks.json')),
		...await readHookConfig(root, path.join(root, '.cursor', 'hooks.json')),
		...await readHookDirectory(root),
	];
	if (entries.length === 0) {
		return undefined;
	}
	return async request => runMatching(root, entries, request);
}

async function runMatching(root: string, entries: HookEntry[], request: HookRequest): Promise<HookDecision | undefined> {
	const matches = entries.filter(entry => entry.event === request.event && matcherAllows(entry.matcher, request));
	let note = '';
	let inject = false;
	for (const entry of matches) {
		const decision = await runEntry(root, entry, request);
		if (decision.action === 'block') {
			return decision;
		}
		if (decision.action === 'inject') {
			inject = true;
		}
		if (decision.message) {
			note = note ? `${note}\n${decision.message}` : decision.message;
		}
	}
	if (!note) {
		return undefined;
	}
	return { action: inject ? 'inject' : 'allow', message: note };
}

async function readHookConfig(root: string, filePath: string): Promise<HookEntry[]> {
	let raw: string;
	try {
		const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(filePath));
		raw = new TextDecoder().decode(bytes);
	} catch {
		return [];
	}
	try {
		return entriesFromConfig(JSON.parse(raw), root);
	} catch {
		return [];
	}
}

function entriesFromConfig(value: unknown, root: string): HookEntry[] {
	if (!value || typeof value !== 'object') {
		return [];
	}
	const hooks = Object.fromEntries(Object.entries(value)).hooks;
	if (!hooks || typeof hooks !== 'object') {
		return [];
	}
	const entries: HookEntry[] = [];
	for (const [name, items] of Object.entries(hooks)) {
		const event = EVENT_NAMES[name];
		if (!event || !Array.isArray(items)) {
			continue;
		}
		for (const item of items) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const fields = Object.fromEntries(Object.entries(item));
			if (typeof fields.command !== 'string' || !isInside(root, path.resolve(root, scriptToken(fields.command)))) {
				continue;
			}
			entries.push({
				event,
				command: fields.command,
				failClosed: fields.failClosed === true,
				matcher: typeof fields.matcher === 'string' ? fields.matcher : undefined,
			});
		}
	}
	return entries;
}

async function readHookDirectory(root: string): Promise<HookEntry[]> {
	const dir = path.join(root, '.teenva', 'hooks');
	let names: [string, vscode.FileType][];
	try {
		names = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
	} catch {
		return [];
	}
	const entries: HookEntry[] = [];
	for (const [name, type] of names) {
		if (type !== vscode.FileType.File) {
			continue;
		}
		const event = EVENT_NAMES[name];
		if (!event) {
			continue;
		}
		entries.push({ event, command: path.join(dir, name), failClosed: false });
	}
	return entries;
}

function matcherAllows(matcher: string | undefined, request: HookRequest): boolean {
	if (!matcher) {
		return true;
	}
	const haystack = `${request.tool ?? ''} ${request.command ?? ''} ${request.path ?? ''}`;
	if (matcher.startsWith('/') && matcher.endsWith('/') && matcher.length > 2) {
		try {
			return new RegExp(matcher.slice(1, -1)).test(haystack);
		} catch {
			return false;
		}
	}
	return haystack.includes(matcher);
}

async function runEntry(root: string, entry: HookEntry, request: HookRequest): Promise<HookDecision> {
	const launched = launch(entry.command, root);
	if (!launched) {
		return entry.failClosed
			? { action: 'block', message: 'hook command is outside the workspace' }
			: { action: 'allow', message: 'hook command is outside the workspace and failed open' };
	}
	return new Promise(resolve => {
		let stdout = '';
		let settled = false;
		const finish = (decision: HookDecision) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			resolve(decision);
		};
		const child = spawn(launched.bin, launched.args, { cwd: root, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
		const timer = setTimeout(() => {
			child.kill();
			finish(entry.failClosed
				? { action: 'block', message: 'hook timed out' }
				: { action: 'allow', message: 'hook timed out and failed open' });
		}, HOOK_TIMEOUT_MS);
		child.stdout.on('data', chunk => {
			stdout += String(chunk);
		});
		child.on('error', () => {
			finish(entry.failClosed
				? { action: 'block', message: 'hook failed to start' }
				: { action: 'allow', message: 'hook failed to start and failed open' });
		});
		child.on('close', () => {
			const decision = interpretHookStdout(stdout);
			if (entry.failClosed && decision.message === 'hook returned invalid JSON') {
				finish({ action: 'block', message: decision.message });
				return;
			}
			finish(decision);
		});
		child.stdin.write(JSON.stringify({
			event: request.event,
			tool: request.tool,
			path: request.path,
			command: request.command,
		}));
		child.stdin.end();
	});
}

function launch(command: string, root: string): { bin: string; args: string[] } | undefined {
	const parts = command.trim().split(/\s+/).filter(part => part.length > 0);
	if (parts.length === 0) {
		return undefined;
	}
	const runners = new Set(['node', 'python3', 'bash']);
	if (runners.has(parts[0] ?? '')) {
		const script = parts[1];
		if (!script) {
			return undefined;
		}
		const resolved = path.resolve(root, script);
		if (!isInside(root, resolved)) {
			return undefined;
		}
		return { bin: parts[0] ?? 'node', args: [resolved, ...parts.slice(2)] };
	}
	const resolved = path.resolve(root, parts[0] ?? '');
	if (!isInside(root, resolved)) {
		return undefined;
	}
	return { bin: resolved, args: parts.slice(1) };
}

function scriptToken(command: string): string {
	const parts = command.trim().split(/\s+/);
	const runners = new Set(['node', 'python3', 'bash']);
	if (runners.has(parts[0] ?? '')) {
		return parts[1] ?? '';
	}
	return parts[0] ?? '';
}

function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
