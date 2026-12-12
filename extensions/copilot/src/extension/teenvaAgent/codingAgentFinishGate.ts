/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { goalFromPrompt } from '../../../../../teenva-agent/src/goals.ts';
import type { Goal } from '../../../../../teenva-agent/src/types.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';

/** Workbench `task_complete` calls this before it reports success. */
export const TASK_COMPLETE_GATE_COMMAND = 'teenva.ai.taskCompleteGate';

export interface FinishGateFileRef {
	uri: string;
	path: string;
}

export interface FinishGateDiagnostic {
	path: string;
	message: string;
}

/** Facts the task_complete tool can already see, plus file reads this gate performs. */
export interface TaskCompleteGateInput {
	/** True when task_complete could read the chat request, including its mode name. */
	requestSeen?: boolean;
	modeName?: string;
	/** Omitted when the user prompt for this turn could not be read. */
	prompt?: string;
	/** Omitted when the files touched in this turn could not be listed. An empty list means none were recorded. */
	touchedFiles?: FinishGateFileRef[];
	/** Omitted when diagnostics for those files could not be read. */
	diagnostics?: FinishGateDiagnostic[];
}

export interface FinishGateFile {
	path: string;
	content?: string;
	readError?: boolean;
}

export interface GoalFileFact {
	id: string;
	path: string;
	resolveError?: string;
	exists: boolean;
	content?: string;
	readError?: string;
}

export interface FinishGateDecision {
	refusal?: string;
	unreachable: string[];
}

interface PreparedFinishGate {
	requestSeen?: boolean;
	modeName?: string;
	prompt?: string;
	touchedFiles?: FinishGateFile[];
	diagnostics?: FinishGateDiagnostic[];
	goal?: Goal;
	goalFiles?: GoalFileFact[];
}

/**
 * Same workspace rule as `resolveInWorkspace` in teenva-agent/src/tools.ts.
 * Inlined so this gate does not pull the tool dispatcher into the extension.
 */
function resolveInWorkspace(root: string, inputPath: string): string | { error: string } {
	const resolved = path.resolve(root, inputPath);
	const relative = path.relative(root, resolved);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return { error: `path is outside the workspace: ${inputPath}` };
	}
	return resolved;
}

function isMissing(error: unknown): boolean {
	return error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
}

function unmetGoalMessages(goal: Goal, files: readonly GoalFileFact[]): string[] {
	if (goal.checks.length === 0) {
		return ['the goal has no evidence checks'];
	}
	const unmet: string[] = [];
	for (const check of goal.checks) {
		const fact = files.find(file => file.id === check.id);
		if (!fact) {
			unmet.push(`${check.id}: ${check.path} is missing`);
			continue;
		}
		if (fact.resolveError) {
			unmet.push(`${check.id}: ${fact.resolveError}`);
			continue;
		}
		if (!fact.exists) {
			unmet.push(`${check.id}: ${check.path} is missing`);
			continue;
		}
		if (fact.readError) {
			unmet.push(`${check.id}: ${fact.readError}`);
			continue;
		}
		if (check.contains && !fact.content?.includes(check.contains)) {
			unmet.push(`${check.id}: ${check.path} does not contain ${JSON.stringify(check.contains)}`);
		}
	}
	return unmet;
}

/**
 * Pure decision. Matches the Teenva finish order: dirty diagnostics, then a
 * leftover `TEENVA_DEBUG` marker in debug mode, then a failing `/goal` check.
 * A disabled Copilot loop refuses nothing.
 */
export function finishGateDecision(input: PreparedFinishGate): FinishGateDecision {
	if (!useCopilotAgentLoop()) {
		return { unreachable: [] };
	}
	const unreachable: string[] = [];
	if (input.diagnostics === undefined) {
		unreachable.push('diagnostics check: workspace diagnostics for files touched in this turn were not available to task_complete');
	} else if (input.diagnostics.length > 0) {
		const first = input.diagnostics[0];
		return {
			refusal: `task_complete blocked: ${input.diagnostics.length} diagnostic(s). First: ${first.path}: ${first.message}`,
			unreachable,
		};
	}

	if (!input.requestSeen) {
		unreachable.push('TEENVA_DEBUG check: chat mode was not available to task_complete');
	} else if (agentModeFromChatMode(input.modeName) === 'debug') {
		if (input.touchedFiles === undefined) {
			unreachable.push('TEENVA_DEBUG check: the files touched in this turn were not available to task_complete');
		} else {
			for (const file of input.touchedFiles) {
				if (file.readError) {
					unreachable.push(`TEENVA_DEBUG check: could not read ${file.path}`);
					continue;
				}
				if (file.content?.includes('TEENVA_DEBUG')) {
					return {
						refusal: `task_complete blocked: ${file.path} still contains TEENVA_DEBUG. Remove the temporary log first.`,
						unreachable,
					};
				}
			}
		}
	}

	if (input.prompt === undefined) {
		unreachable.push('goal check: the user prompt was not available to task_complete');
	} else if (input.goal) {
		const unmet = unmetGoalMessages(input.goal, input.goalFiles ?? []);
		if (unmet.length > 0) {
			return {
				refusal: `task_complete blocked: the goal is still active. Unmet: ${unmet.join('; ')}`,
				unreachable,
			};
		}
	}

	return { unreachable };
}

async function readTouchedFiles(files: readonly FinishGateFileRef[] | undefined): Promise<FinishGateFile[] | undefined> {
	if (!files) {
		return undefined;
	}
	const read: FinishGateFile[] = [];
	for (const file of files) {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(file.uri));
			read.push({ path: file.path, content: new TextDecoder().decode(bytes) });
		} catch (error) {
			if (isMissing(error)) {
				read.push({ path: file.path, content: '' });
			} else {
				read.push({ path: file.path, readError: true });
			}
		}
	}
	return read;
}

async function readGoalFiles(goal: Goal): Promise<GoalFileFact[]> {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const facts: GoalFileFact[] = [];
	for (const check of goal.checks) {
		if (!root) {
			facts.push({ id: check.id, path: check.path, resolveError: 'no workspace folder is open', exists: false });
			continue;
		}
		const resolved = resolveInWorkspace(root, check.path);
		if (typeof resolved !== 'string') {
			facts.push({ id: check.id, path: check.path, resolveError: resolved.error, exists: false });
			continue;
		}
		const uri = vscode.Uri.file(resolved);
		try {
			await vscode.workspace.fs.stat(uri);
		} catch (error) {
			if (isMissing(error)) {
				facts.push({ id: check.id, path: check.path, exists: false });
			} else {
				facts.push({ id: check.id, path: check.path, exists: false, resolveError: `could not read ${check.path}` });
			}
			continue;
		}
		if (!check.contains) {
			facts.push({ id: check.id, path: check.path, exists: true });
			continue;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			facts.push({ id: check.id, path: check.path, exists: true, content: new TextDecoder().decode(bytes) });
		} catch {
			facts.push({ id: check.id, path: check.path, exists: true, readError: `could not read ${check.path}` });
		}
	}
	return facts;
}

/** Applies `useCopilotAgentLoop()`, then the pure finish decision. */
export async function taskCompleteGate(input: TaskCompleteGateInput): Promise<FinishGateDecision> {
	if (!useCopilotAgentLoop()) {
		return { unreachable: [] };
	}
	const goal = input.prompt === undefined ? undefined : goalFromPrompt(input.prompt);
	const [touchedFiles, goalFiles] = await Promise.all([
		readTouchedFiles(input.touchedFiles),
		goal ? readGoalFiles(goal) : Promise.resolve(undefined),
	]);
	return finishGateDecision({
		requestSeen: input.requestSeen === true,
		modeName: input.modeName,
		prompt: input.prompt,
		touchedFiles,
		diagnostics: input.diagnostics,
		goal,
		goalFiles,
	});
}

function asGateInput(value: unknown): TaskCompleteGateInput {
	if (!value || typeof value !== 'object') {
		return {};
	}
	const record = value as Record<string, unknown>;
	const input: TaskCompleteGateInput = {};
	if (record.requestSeen === true) {
		input.requestSeen = true;
	}
	if (typeof record.modeName === 'string') {
		input.modeName = record.modeName;
	}
	if (typeof record.prompt === 'string') {
		input.prompt = record.prompt;
	}
	if (Array.isArray(record.touchedFiles)) {
		const touchedFiles: FinishGateFileRef[] = [];
		for (const item of record.touchedFiles) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const file = item as { uri?: unknown; path?: unknown };
			if (typeof file.uri === 'string' && typeof file.path === 'string') {
				touchedFiles.push({ uri: file.uri, path: file.path });
			}
		}
		input.touchedFiles = touchedFiles;
	}
	if (Array.isArray(record.diagnostics)) {
		const diagnostics: FinishGateDiagnostic[] = [];
		for (const item of record.diagnostics) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const diagnostic = item as { path?: unknown; message?: unknown };
			if (typeof diagnostic.path === 'string' && typeof diagnostic.message === 'string') {
				diagnostics.push({ path: diagnostic.path, message: diagnostic.message });
			}
		}
		input.diagnostics = diagnostics;
	}
	return input;
}

let registered = false;

export function registerTaskCompleteGate(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.commands.registerCommand(TASK_COMPLETE_GATE_COMMAND, (input: unknown) => taskCompleteGate(asGateInput(input)));
}

registerTaskCompleteGate();
