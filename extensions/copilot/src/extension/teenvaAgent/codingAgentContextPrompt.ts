/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BasePromptElementProps, PromptElement, TextChunk, type PromptPiece } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { readMemories } from '../../../../../teenva-agent/src/memories.ts';
import { repoIdForWorkspace, syncMemoriesFromRemote } from '../../../../../teenva-agent/src/memory-sync.ts';
import { resolveRemote } from './codeIndexSync';
import { classifyTask, promptTrimEnabled, TrimSessionMemo, trimContextForTask } from '../../../../../teenva-agent/src/prompt-trim.ts';
import { skillCatalog } from '../../../../../teenva-agent/src/tools.ts';
import { workspaceBoundaryNote } from '../../../../../teenva-agent/src/workspace-boundary.ts';
import { uiGuidanceBlock } from '../../../../../teenva-agent/src/ui-guidance.ts';
import { DELEGATION_NOTE, WORKING_STYLE_NOTE } from '../../../../../teenva-agent/src/working-style.ts';
import type { TeenvaHost } from '../../../../../teenva-agent/src/types.ts';
import { appendCodingAgentModeOverlay } from './codingAgentModePrompt';
import { allowOutsideWorkspace, useCopilotAgentLoop } from './copilotLoopSetting';
import { loadTeenvaWorkspaceContext } from './workspaceContext';

const execFileAsync = promisify(execFile);

/** Setting for the per-task prompt trim. On by default. The env var `TEENVA_PROMPT_TRIM=0` also turns it off. */
export const TEENVA_TRIM_PROMPT_SETTING = 'teenva.agent.trimPrompt';

/** Setting for the "when to delegate" block of the working style. On by default. `TEENVA_DELEGATION_NOTE=0` also turns it off. */
export const TEENVA_DELEGATION_NOTE_SETTING = 'teenva.agent.delegationNote';

function workingStyleBlock(): string {
	// WORKING_STYLE_NOTE already leaves the block out when the env var is off. The setting removes it the same way.
	return vscode.workspace?.getConfiguration?.()?.get<boolean>(TEENVA_DELEGATION_NOTE_SETTING) === false
		? WORKING_STYLE_NOTE.replace(`\n\n${DELEGATION_NOTE}`, '')
		: WORKING_STYLE_NOTE;
}

/** What the prompt builder knows about the current turn. Without it the full context is sent. */
export interface CodingAgentTurnInfo {
	readonly query?: string;
	readonly historyLength?: number;
	/** Pins the decision for a conversation so the prompt prefix does not change between turns. */
	readonly sessionKey?: string;
}

const trimMemo = new TrimSessionMemo();

function trimPromptEnabled(): boolean {
	return promptTrimEnabled() && vscode.workspace?.getConfiguration?.()?.get<boolean>(TEENVA_TRIM_PROMPT_SETTING) !== false;
}

/**
 * Small tasks get a compact repo map, rules and skill list (see `prompt-trim.ts`). Returns the input
 * unchanged when the switch is off, the turn is unknown, or the classifier is not sure.
 */
export function trimCodingContextForTurn<T extends { rules: readonly string[]; repoMap?: string; skillCatalog: string; memories?: string }>(
	context: T,
	turn: CodingAgentTurnInfo | undefined,
	modeName: string | undefined,
): T {
	if (!turn || turn.query === undefined || !trimPromptEnabled()) {
		return context;
	}
	const decision = trimMemo.resolve(
		turn.sessionKey,
		classifyTask({ query: turn.query, historyLength: turn.historyLength, modeName }),
		turn.query,
	);
	return decision.size === 'small' ? { ...context, ...trimContextForTask(context, 'small', decision.query) } : context;
}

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
 * Capped workspace block, plus the contract for Ask, Plan, Agent, Debug, or Autopilot.
 * Returns empty when {@link useCopilotAgentLoop} is off. A mode with no
 * workspace root still returns the mode contract.
 */
export async function teenvaCodingAgentContextText(workspaceRoot?: string, modeName?: string, turn?: CodingAgentTurnInfo, permissionLevel?: string): Promise<string> {
	if (!useCopilotAgentLoop()) {
		return '';
	}
	return appendCodingAgentModeOverlay(await loadWorkspaceCodingContext(workspaceRoot, modeName, turn), modeName, permissionLevel);
}

async function loadWorkspaceCodingContext(workspaceRoot?: string, modeName?: string, turn?: CodingAgentTurnInfo): Promise<string> {
	const root = workspaceRoot || vscode.workspace?.workspaceFolders?.[0]?.uri.fsPath;
	if (!root) {
		return '';
	}
	const boundary = allowOutsideWorkspace() ? '' : workspaceBoundaryNote(workspaceFolderPaths(root));
	try {
		const host = memoryHost(root);
		try {
			await syncMemoriesFromRemote(host, await resolveRemote(), repoIdForWorkspace(root));
		} catch {
			// Offline or unsigned: keep the local cache.
		}
		const [context, memories] = await Promise.all([
			loadTeenvaWorkspaceContext(root),
			readMemories(host),
		]);
		// The boundary note and the working-style block are added by formatCodingContext and are never trimmed.
		return formatCodingContext({
			boundary,
			...trimCodingContextForTurn({
				rules: context.rules,
				repoMap: context.repoMap,
				skillCatalog: skillCatalog(context.skills),
				memories,
			}, turn, modeName),
		});
	} catch {
		return boundary;
	}
}

/** `root` first, then the other open folders. */
function workspaceFolderPaths(root: string): string[] {
	const others = (vscode.workspace?.workspaceFolders ?? []).map(folder => folder.uri.fsPath).filter(folder => folder !== root);
	return [root, ...others];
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
export function formatCodingContext(input: {
	boundary?: string;
	rules: readonly string[];
	repoMap?: string;
	skillCatalog: string;
	memories?: string;
}): string {
	const blocks: string[] = [];
	if (input.boundary) {
		blocks.push(input.boundary);
	}
	// Static text, so it never changes the prompt prefix between turns.
	blocks.push(workingStyleBlock());
	// Only for workspaces that have UI files (5.3.F1, 5.5.F2); same text every turn.
	const uiGuidance = uiGuidanceBlock(input.repoMap);
	if (uiGuidance) {
		blocks.push(uiGuidance);
	}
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
		async writeFile(filePath: string, content: string): Promise<void> {
			await vscode.workspace.fs.writeFile(vscode.Uri.file(filePath), new TextEncoder().encode(content));
		},
	};
	return host as TeenvaHost;
}
