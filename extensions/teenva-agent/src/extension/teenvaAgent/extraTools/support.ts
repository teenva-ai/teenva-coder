/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { LanguageModelTextPart, LanguageModelToolResult } from 'vscode';
import * as vscode from 'vscode';
import { agentModeFromChatMode } from '../../../../../../teenva-agent/src/chat-selection.ts';
import { remoteJson, remoteText, remoteUpload, type RemoteClient, type RemoteResponse } from '../../../../../../teenva-agent/src/remote.ts';
import { resolveInWorkspace } from '../../../../../../teenva-agent/src/tools.ts';
import { useCopilotAgentLoop } from '../copilotLoopSetting';

const execFileAsync = promisify(execFile);

/** Default Teenva chat-completions URL. Used only when the editor has not resolved a custom endpoint. */
const DEFAULT_CHAT_COMPLETIONS_URL = 'https://ai-api.teenvaai.in/api/v1/chat/completions';
const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';

const MEDIA_TYPES: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.m4a': 'audio/mp4',
	'.ogg': 'audio/ogg',
	'.webm': 'audio/webm',
	'.flac': 'audio/flac',
};

export function textResult(text: string): LanguageModelToolResult {
	return new LanguageModelToolResult([new LanguageModelTextPart(text)]);
}

/** Short result when the Copilot loop flag is off. Package.json `when` also hides the tool. */
export function toolOff(name: string): LanguageModelToolResult | undefined {
	if (useCopilotAgentLoop()) {
		return undefined;
	}
	return textResult(`${name} is off unless teenva.agent.codingPolicies.enabled is enabled.`);
}

export function workspaceRoot(): string | undefined {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * Ask or plan, when the invocation carries a mode name. An unknown mode stays available.
 * The model id is not consulted.
 */
let notedChatMode: string | undefined;

/** The loop records the chat mode so a tool can refuse work Ask and Plan do not allow. */
export function noteChatModeName(name: string | undefined): void {
	notedChatMode = name;
}

export function blockedChatMode(options: object, toolName: string): string | undefined {
	const record = options as { modeInstructions2?: { name?: string }; chatModeName?: string };
	const name = record.modeInstructions2?.name ?? record.chatModeName ?? notedChatMode;
	if (!name) {
		return undefined;
	}
	const mode = agentModeFromChatMode(name);
	if (mode === 'ask' || mode === 'plan') {
		return `${toolName} is not available in ${mode} mode`;
	}
	return undefined;
}

/**
 * Active custom-endpoint chat completions URL with `/chat/completions` stripped,
 * plus the API key that endpoint already has. The invoking model id is forwarded
 * to the existing resolver and does not select a code path.
 */
export async function teenvaRemote(options: object): Promise<RemoteClient> {
	const modelId = readModelId(options);
	const resolved = await resolveRuntimeModel(modelId) ?? (modelId ? await resolveRuntimeModel(undefined) : undefined);
	const url = resolved?.url ?? DEFAULT_CHAT_COMPLETIONS_URL;
	return {
		baseUrl: url.replace(/\/chat\/completions\/?$/, ''),
		apiKey: resolved?.apiKey,
	};
}

function readModelId(options: object): string | undefined {
	try {
		const id = (options as { model?: { id?: string } }).model?.id;
		return typeof id === 'string' && id.length > 0 ? id : undefined;
	} catch {
		return undefined;
	}
}

async function resolveRuntimeModel(modelId: string | undefined): Promise<{ url: string; apiKey?: string } | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND, modelId);
	} catch {
		return undefined;
	}
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as { url?: unknown; apiKey?: unknown };
	if (typeof record.url !== 'string' || record.url.length === 0) {
		return undefined;
	}
	const apiKey = typeof record.apiKey === 'string' && record.apiKey ? record.apiKey : undefined;
	return { url: record.url, apiKey };
}

export async function postTeenvaJson(options: object, route: string, body: unknown): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	try {
		return remoteText(await remoteJson(await teenvaRemote(options), route, body));
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function postTeenvaFile(
	options: object,
	route: string,
	file: { name: string; type: string; bytes: Uint8Array },
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	try {
		return remoteText(await remoteUpload(await teenvaRemote(options), route, file));
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function postTeenvaSpeech(options: object, input: string): Promise<RemoteResponse | { error: string }> {
	try {
		return await remoteJson(await teenvaRemote(options), '/audio/speech', { input });
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

export async function readWorkspaceFile(root: string, inputPath: string): Promise<{ name: string; type: string; bytes: Uint8Array } | { error: string }> {
	const filePath = inputPath.trim();
	if (!filePath) {
		return { error: 'A workspace path is required.' };
	}
	const resolved = resolveInWorkspace(root, filePath);
	if (typeof resolved !== 'string') {
		return { error: resolved.error };
	}
	try {
		const bytes = new Uint8Array(await readFile(resolved));
		const extension = path.extname(resolved).toLowerCase();
		return { name: path.basename(resolved), type: MEDIA_TYPES[extension] ?? 'application/octet-stream', bytes };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

export function resolveWorkspaceFile(root: string, inputPath: string): string | { error: string } {
	return resolveInWorkspace(root, inputPath);
}

export async function runArgv(file: string, args: readonly string[], cwd: string): Promise<{ exitCode: number; output: string }> {
	try {
		const result = await execFileAsync(file, [...args], { cwd, timeout: 60_000, maxBuffer: 500_000, encoding: 'utf8' });
		return { exitCode: 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
	} catch (error) {
		const failed = error as { code?: number; stdout?: string; stderr?: string; message?: string };
		const output = `${failed.stdout ?? ''}${failed.stderr ?? ''}`;
		return { exitCode: typeof failed.code === 'number' ? failed.code : 1, output: output || failed.message || `${file} failed` };
	}
}

export async function directoryIsGitRepository(root: string): Promise<boolean> {
	try {
		const result = await execFileAsync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { timeout: 15_000, maxBuffer: 100_000, encoding: 'utf8' });
		return result.stdout.trim() === 'true';
	} catch {
		return false;
	}
}

/** True when `file` can be spawned. Missing or unexecutable binaries are false. */
export async function commandIsAvailable(file: string): Promise<boolean> {
	try {
		await execFileAsync(file, ['--version'], { timeout: 15_000, maxBuffer: 100_000, encoding: 'utf8' });
		return true;
	} catch (error) {
		const failed = error as { code?: unknown; message?: string };
		if (failed.code === 'ENOENT' || failed.code === 'EACCES' || failed.code === 'EPERM') {
			return false;
		}
		return !/ENOENT/.test(failed.message ?? '');
	}
}

/** A git checkout with a remote that points at github.com. */
export async function directoryIsGitHubRepository(root: string): Promise<boolean> {
	if (!await directoryIsGitRepository(root)) {
		return false;
	}
	try {
		const result = await execFileAsync('git', ['-C', root, 'remote', '-v'], { timeout: 15_000, maxBuffer: 100_000, encoding: 'utf8' });
		return /github\.com[:/]/i.test(result.stdout);
	} catch {
		return false;
	}
}
