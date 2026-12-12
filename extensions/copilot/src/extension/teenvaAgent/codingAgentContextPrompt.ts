/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BasePromptElementProps, PromptElement, TextChunk, type PromptPiece } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { readMemories } from '../../../../../teenva-agent/src/memories.ts';
import { skillCatalog } from '../../../../../teenva-agent/src/tools.ts';
import type { TeenvaHost } from '../../../../../teenva-agent/src/types.ts';
import { appendCodingAgentDebugOverlay } from './codingAgentModePrompt';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { loadTeenvaWorkspaceContext } from './workspaceContext';

const execFileAsync = promisify(execFile);

/** Same character cap `runtime.ts` uses when it reloads git status into workspace-now. */
const GIT_STATUS_CAP = 2_000;
const FILES_WRITTEN_SHOWN = 8;

export interface TeenvaCodingAgentContextProps extends BasePromptElementProps {
	/** Prebuilt block from {@link teenvaCodingAgentContextText}. Empty when the Copilot loop flag is off. */
	readonly text: string;
}

/**
 * Rules, repository map, skill catalog, and memories for the Copilot agent prompt.
 * Copilot's own system prompt stays in place; this element only adds the workspace block.
 * `loadTeenvaWorkspaceContext` calls `assembleContext`, which keeps RULE_CAP (4000),
 * RULES_TOTAL_CAP (16000), and MAP_CAP (12000). Those caps are not raised here.
 */
export class TeenvaCodingAgentContext extends PromptElement<TeenvaCodingAgentContextProps> {
	override render(): PromptPiece | undefined {
		if (!useCopilotAgentLoop()) {
			return undefined;
		}
		const text = this.props.text.trim();
		if (text.length === 0) {
			return undefined;
		}
		return { ctor: TextChunk, props: {}, children: [text] };
	}
}

/**
 * Capped workspace block, plus the debug contract when `modeName` is debug.
 * Returns empty when {@link useCopilotAgentLoop} is off. A debug chat with no
 * workspace root still returns the debug contract.
 */
export async function teenvaCodingAgentContextText(workspaceRoot?: string, modeName?: string): Promise<string> {
	if (!useCopilotAgentLoop()) {
		return '';
	}
	return appendCodingAgentDebugOverlay(await loadWorkspaceCodingContext(workspaceRoot), modeName);
}

async function loadWorkspaceCodingContext(workspaceRoot?: string): Promise<string> {
	const root = workspaceRoot || vscode.workspace?.workspaceFolders?.[0]?.uri.fsPath;
	if (!root) {
		return '';
	}
	try {
		const [context, memories] = await Promise.all([
			loadTeenvaWorkspaceContext(root),
			readMemories(memoryHost(root)),
		]);
		return formatCodingContext({
			rules: context.rules,
			repoMap: context.repoMap,
			skillCatalog: skillCatalog(context.skills),
			memories,
		});
	} catch {
		return '';
	}
}

export function workspaceRootFromToken(token: unknown): string | undefined {
	if (!token || typeof token !== 'object') {
		return undefined;
	}
	const workingDirectory = (token as { workingDirectory?: { fsPath?: unknown } }).workingDirectory;
	return typeof workingDirectory?.fsPath === 'string' && workingDirectory.fsPath.length > 0
		? workingDirectory.fsPath
		: undefined;
}

export interface WorkspaceNowTodo {
	id: string;
	status: string;
	content: string;
}

/**
 * Reloads the workspace-now block the way `buildSystemPrompt` appends it after compaction.
 * That piece is inline in `buildSystemPrompt`, not a separate function, so the heading matches it here.
 * The in-loop compaction and the coding-agent summarizer both call this after a summary is written.
 */
export async function rebuildWorkspaceNow(input: {
	workspaceRoot: string;
	todos?: readonly WorkspaceNowTodo[];
	filesWritten?: readonly string[];
	filesTouched?: readonly string[];
}): Promise<string> {
	const facts = await workspaceFacts(input);
	return `# Workspace now\n\nLoaded again at the last compaction. Prefer this over the session summary when they disagree.\n\n${facts}`;
}

/**
 * Section headings match `buildSystemPrompt` aside from the stable Teenva system prefix,
 * which stays out of Copilot's prompt.
 */
function formatCodingContext(input: {
	rules: readonly string[];
	repoMap?: string;
	skillCatalog: string;
	memories?: string;
}): string {
	const blocks: string[] = [];
	if (input.rules.length > 0) {
		blocks.push(`# Rules\n\nWhen two rules disagree, the later one wins.\n\n${input.rules.join('\n\n')}`);
	}
	if (input.repoMap) {
		blocks.push(`# Repository\n\n${input.repoMap}`);
	}
	if (input.skillCatalog) {
		blocks.push(`# Skills\n\nLoad a skill with the skill tool when the task matches. Catalog:\n${input.skillCatalog}`);
	}
	if (input.memories) {
		blocks.push(`# Memories\n\nFacts from .teenva/memories.md. The user can delete a line.\n\n${input.memories}`);
	}
	return blocks.join('\n\n');
}

async function workspaceFacts(input: {
	workspaceRoot: string;
	todos?: readonly WorkspaceNowTodo[];
	filesWritten?: readonly string[];
	filesTouched?: readonly string[];
}): Promise<string> {
	const todos = input.todos ?? [];
	const todoLines = todos.length === 0
		? '(none)'
		: todos.map(todo => `- ${todo.status} ${todo.id}: ${todo.content}`).join('\n');
	const written = [...(input.filesWritten ?? [])].slice(-FILES_WRITTEN_SHOWN);
	const fileLines = written.length === 0 ? '(none)' : written.map(file => `- ${file}`).join('\n');
	const touched = [...(input.filesTouched ?? [])];
	const touchedLines = touched.length === 0 ? '(none)' : touched.map(file => `- ${file}`).join('\n');
	const git = await gitStatus(input.workspaceRoot);
	return `Todos:\n${todoLines}\n\nGit status:\n${git}\n\nFiles written this run:\n${fileLines}\n\nRecent files (paths only; read them again instead of trusting a snippet in the summary):\n${touchedLines}\n\nOpen terminals (do not start a second copy of one that is already running):\n${openTerminalNames()}`;
}

function openTerminalNames(): string {
	const terminals = vscode.window?.terminals ?? [];
	if (terminals.length === 0) {
		return '(none)';
	}
	return terminals.slice(0, 8).map(terminal => `- ${terminal.name}`).join('\n');
}

async function gitStatus(workspaceRoot: string): Promise<string> {
	if (!workspaceRoot) {
		return '(unavailable)';
	}
	try {
		const status = await execFileAsync('git', ['status', '--short'], { cwd: workspaceRoot, timeout: 5_000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
		const diff = await execFileAsync('git', ['diff', '--stat'], { cwd: workspaceRoot, timeout: 5_000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
		const text = `${status.stdout ?? ''}${diff.stdout ?? ''}`.trim();
		return (text || '(clean)').slice(0, GIT_STATUS_CAP);
	} catch {
		return '(unavailable)';
	}
}

function memoryHost(root: string): TeenvaHost {
	const host = {
		workspaceRoot: root,
		async fileExists(filePath: string): Promise<boolean> {
			try {
				await vscode.workspace.fs.stat(vscode.Uri.file(filePath));
				return true;
			} catch {
				return false;
			}
		},
		async readFile(filePath: string): Promise<string> {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(filePath));
			return new TextDecoder().decode(bytes);
		},
	};
	return host as TeenvaHost;
}
