/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { agentModeFromChatMode, createChatCompletionsModel, goalFromPrompt, isTeenvaModelSelection, parseSessionLog, probeModel, runAgent, sessionLogRelative, type Diagnostic, type Message, type RunResult, type TeenvaHost, type ToolEvent } from '../../../../../teenva-agent/src/index.ts';
import { TerminalBook } from '../../../../../teenva-agent/src/terminal-sessions.ts';
import { addGitWorktree, removeGitWorktree } from '../../../../../teenva-agent/src/worktree.ts';
import { BrowserSession } from './browserSession';
import { callEditorMcpTool, listedMcpTools, prepareMcpServers } from './mcpBridge';
import { ChatQuestion, ChatQuestionType, ChatToolInvocationPart } from '../../vscodeTypes';
import { createWorkspaceHook } from './workspaceHooks';
import { beginCheckpoint, checkpointFileCount, persistCheckpoint, restoreCheckpoint } from './checkpointLedger';
import { closeSteerQueue, openSteerQueue } from './steerSession';
import { loadWorkspaceSearchIndex } from './workspaceSearchIndex';
import { loadTeenvaWorkspaceContext } from './workspaceContext';
import './teenvaTab';

const execArgv = promisify(execFile);
const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';

interface ResolvedTeenvaModel {
	url: string;
	modelId: string;
	apiKey?: string;
	vision: boolean;
	maxInputTokens: number;
	maxOutputTokens: number;
}

interface TeenvaChatStream {
	markdown(value: string | vscode.MarkdownString): void;
	externalEdit?(target: vscode.Uri | vscode.Uri[], callback: () => Thenable<unknown>): Thenable<string>;
	questionCarousel?(questions: ChatQuestion[], allowSkip?: boolean): Thenable<Record<string, unknown> | undefined>;
	progress?(value: string): void;
	warning?(message: string | vscode.MarkdownString): void;
	push?(part: ChatToolInvocationPart): void;
}

export function shouldHandleTeenvaChat(request: vscode.ChatRequest): boolean {
	if (request.subAgentInvocationId) {
		return false;
	}
	return isTeenvaModelSelection(request.model);
}

/** Runs the Teenva agent loop for a chat turn and renders tools in the chat stream. */
export async function runTeenvaChat(request: vscode.ChatRequest, context: vscode.ChatContext, stream: TeenvaChatStream, token: vscode.CancellationToken): Promise<vscode.ChatResult> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		stream.markdown('Open a folder, then ask Teenva AI again.');
		return {};
	}

	const resolved = await resolveModel(request.model.id);
	if (!resolved) {
		stream.markdown('Teenva AI is selected, but its endpoint is not configured. Run **Teenva AI: Set Up Model**.');
		return {};
	}

	const modeName = (request as { modeInstructions2?: { name?: string } }).modeInstructions2?.name;
	const mode = agentModeFromChatMode(modeName);
	const root = folder.uri.fsPath;
	const requestId = (request as { id?: string }).id;
	const workspaceContext = await loadTeenvaWorkspaceContext(root);
	const hook = await createWorkspaceHook(root);
	const searchIndex = await loadWorkspaceSearchIndex(root);
	const steer = openSteerQueue();
	const browser = new BrowserSession();
	const prior = await priorSession(root, context.history);
	await prepareMcpServers(token);
	const host = createWorkspaceHost(root, requestId, mode, stream, token, browser, request.toolInvocationToken);
	const model = createChatCompletionsModel({
		url: resolved.url,
		modelId: resolved.modelId,
		apiKey: resolved.apiKey,
		vision: resolved.vision,
		maxInputTokens: resolved.maxInputTokens,
		maxOutputTokens: resolved.maxOutputTokens,
		fetchImpl: (input, init) => fetchWithCancellation(input, init, token),
	});

	let result: RunResult;
	try {
		result = await runAgent({
		model,
		host,
		remote: {
			baseUrl: resolved.url.replace(/\/chat\/completions\/?$/, ''),
			apiKey: resolved.apiKey,
			fetchImpl: (input, init) => fetchWithCancellation(input, init, token),
		},
		profile: model.profile,
		mode,
		userMessage: request.prompt,
		sessionId: prior.sessionId,
		initialMessages: prior.messages ?? historyMessages(context.history),
		rules: workspaceContext.rules,
		repoMap: workspaceContext.repoMap,
		skills: workspaceContext.skills,
		globRules: workspaceContext.globRules,
		invokedSkills: invokedSkill(request.prompt),
		goal: goalFromPrompt(request.prompt),
		searchIndex,
		steer,
		hook,
		approve: action => approveAction(stream, token, action, action),
		onTool: event => showTool(stream, event),
		onAssistantText: text => stream.markdown(text.endsWith('\n') ? text : `${text}\n\n`),
		backoff: async () => {
			if (token.isCancellationRequested) {
				return;
			}
		},
		});
	} finally {
		closeSteerQueue(steer);
		await browser.close();
	}

	if (result.checkpointId) {
		await persistCheckpoint(result.checkpointId);
	}
	return renderResult(stream, token, result);
}

async function resolveModel(modelId: string): Promise<ResolvedTeenvaModel | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND, modelId);
	} catch {
		return undefined;
	}
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	if (typeof record.url !== 'string' || typeof record.modelId !== 'string') {
		return undefined;
	}
	return {
		url: record.url,
		modelId: record.modelId,
		apiKey: typeof record.apiKey === 'string' && record.apiKey ? record.apiKey : undefined,
		vision: record.vision === true,
		maxInputTokens: positiveNumber(record.maxInputTokens, 131_072),
		maxOutputTokens: positiveNumber(record.maxOutputTokens, 16_000),
	};
}

async function priorSession(root: string, history: ReadonlyArray<vscode.ChatRequestTurn | vscode.ChatResponseTurn>): Promise<{ sessionId?: string; messages?: Message[] }> {
	let sessionId: string | undefined;
	for (let index = history.length - 1; index >= 0; index--) {
		const turn = history[index];
		if (!(turn instanceof vscode.ChatResponseTurn)) {
			continue;
		}
		const id = turn.result?.metadata?.teenvaSessionId;
		if (typeof id === 'string' && /^session-\d+$/.test(id)) {
			sessionId = id;
			break;
		}
	}
	if (!sessionId) {
		return {};
	}
	try {
		const text = await readFile(path.join(root, sessionLogRelative(sessionId)), 'utf8');
		const messages = parseSessionLog(text);
		return messages.length > 0 ? { sessionId, messages } : { sessionId };
	} catch {
		return { sessionId };
	}
}

function historyMessages(history: ReadonlyArray<vscode.ChatRequestTurn | vscode.ChatResponseTurn>): Message[] {
	const messages: Message[] = [];
	for (const turn of history) {
		if (turn instanceof vscode.ChatRequestTurn) {
			messages.push({ role: 'user', content: turn.prompt });
			continue;
		}
		const text = turn.response.map(part => part instanceof vscode.ChatResponseMarkdownPart ? part.value.value : '').join('');
		if (text.trim()) {
			messages.push({ role: 'assistant', content: text });
		}
	}
	return messages;
}

function invokedSkill(prompt: string): string[] {
	if (!prompt.startsWith('/') || prompt.startsWith('/shell')) {
		return [];
	}
	const name = prompt.slice(1).split(/\s/, 1)[0];
	return name ? [name] : [];
}

function showTool(stream: TeenvaChatStream, event: ToolEvent): void {
	stream.progress?.(`${event.phase === 'start' ? 'Running' : 'Finished'} ${event.name}`);
	const part = new ChatToolInvocationPart(event.name, event.id, event.phase === 'end' && event.success === false ? event.output : undefined);
	part.isComplete = event.phase === 'end';
	part.isError = event.phase === 'end' && event.success === false;
	if (event.phase === 'end' && event.output) {
		part.pastTenseMessage = event.output.slice(0, 500);
	}
	stream.push?.(part);
}

function renderResult(stream: TeenvaChatStream, token: vscode.CancellationToken, result: RunResult): vscode.ChatResult {
	if (token.isCancellationRequested || /abort/i.test(result.stopDetail ?? '')) {
		return { metadata: resultMetadata(result) };
	}
	if (result.checkpointId && checkpointFileCount(result.checkpointId) > 0) {
		const arg = encodeURIComponent(JSON.stringify(result.checkpointId));
		stream.markdown(`\n\n[Restore files](command:teenva.ai.restoreCheckpoint?${arg})`);
	}
	if (result.stopReason === 'finish' || result.stopReason === 'plan') {
		if (result.finalText) {
			stream.markdown(result.finalText);
		}
		return { metadata: resultMetadata(result) };
	}
	if (result.stopReason === 'model_stop') {
		return { metadata: resultMetadata(result) };
	}
	const detail = result.stopDetail ?? `Teenva AI stopped (${result.stopReason}).`;
	if (stream.warning) {
		stream.warning(detail);
	} else {
		stream.markdown(detail);
	}
	if (result.stopReason === 'auth') {
		stream.markdown('Run **Teenva AI: Set Up Model** and save an API key for this endpoint.');
	}
	return {
		metadata: resultMetadata(result),
		errorDetails: result.stopReason === 'error' || result.stopReason === 'auth' ? { message: detail } : undefined,
	};
}

function resultMetadata(result: RunResult): { teenvaStopReason: string; teenvaSessionId?: string } {
	return {
		teenvaStopReason: result.stopReason,
		...(result.sessionId ? { teenvaSessionId: result.sessionId } : {}),
	};
}

function createWorkspaceHost(
	root: string,
	requestId: string | undefined,
	mode: string,
	stream: TeenvaChatStream,
	token: vscode.CancellationToken,
	browser: BrowserSession,
	toolInvocationToken: vscode.ChatRequest['toolInvocationToken'],
): TeenvaHost {
	let current: Map<string, string | null> | undefined;
	const terminals = new TerminalBook();

	const remember = async (filePath: string) => {
		if (!current || current.has(filePath)) {
			return;
		}
		try {
			current.set(filePath, await readText(filePath));
		} catch {
			current.set(filePath, null);
		}
	};

	const write = async (filePath: string, content: string) => {
		await remember(filePath);
		const uri = vscode.Uri.file(filePath);
		const apply = async () => {
			await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
		};
		if (stream.externalEdit) {
			await stream.externalEdit(uri, apply);
		} else {
			await apply();
		}
	};

	return {
		workspaceRoot: root,
		readFile: readText,
		readBytes: async filePath => vscode.workspace.fs.readFile(vscode.Uri.file(filePath)),
		writeFile: write,
		writeBytes: async (filePath, bytes) => {
			await remember(filePath);
			const uri = vscode.Uri.file(filePath);
			const apply = async () => {
				await vscode.workspace.fs.writeFile(uri, bytes);
			};
			if (stream.externalEdit) {
				await stream.externalEdit(uri, apply);
			} else {
				await apply();
			}
		},
		fileExists: async filePath => {
			try {
				await vscode.workspace.fs.stat(vscode.Uri.file(filePath));
				return true;
			} catch {
				return false;
			}
		},
		listFiles: () => listWorkspaceFiles(root, mode === 'debug'),
		search: input => searchWorkspace(root, input),
		runCommand: async (command, cwd, options) => {
			const directory = path.resolve(root, cwd || root);
			if (!isInside(root, directory)) {
				return { exitCode: 1, output: 'cwd is outside the workspace' };
			}
			return terminals.run(command, directory, options);
		},
		readTerminal: sessionId => Promise.resolve(terminals.read(sessionId)),
		killTerminal: sessionId => Promise.resolve(terminals.kill(sessionId)),
		createWorktree: async label => {
			const dir = await addGitWorktree(root, label);
			return createWorkspaceHost(dir, requestId, mode, stream, token, browser, toolInvocationToken);
		},
		removeWorktree: host => removeGitWorktree(root, host.workspaceRoot),
		browser: request => browser.run(request),
		listMcpTools: async () => listedMcpTools(),
		callMcpTool: (name, input) => callEditorMcpTool(name, input, toolInvocationToken, token),
		runArgv: (file, args, cwd) => {
			const directory = path.resolve(root, cwd || root);
			if (!isInside(root, directory)) {
				return Promise.resolve({ exitCode: 1, output: 'cwd is outside the workspace' });
			}
			return runArgv(file, args, directory);
		},
		checkpoint: async () => {
			const checkpoint = beginCheckpoint(root, requestId);
			current = checkpoint.files;
			void vscode.commands.executeCommand('setContext', 'teenva.ai.checkpointAvailable', true);
			return checkpoint.id;
		},
		restore: async checkpointId => {
			await restoreCheckpoint(checkpointId);
		},
		deleteFile: async filePath => {
			await remember(filePath);
			const uri = vscode.Uri.file(filePath);
			const apply = async () => {
				await vscode.workspace.fs.delete(uri);
			};
			if (stream.externalEdit) {
				await stream.externalEdit(uri, apply);
			} else {
				await apply();
			}
		},
		getDiagnostics: async () => collectErrors(),
	};
}

async function approveAction(stream: TeenvaChatStream, token: vscode.CancellationToken, title: string, detail: string): Promise<boolean> {
	if (token.isCancellationRequested) {
		return false;
	}
	if (stream.questionCarousel) {
		const answer = await stream.questionCarousel([
			new ChatQuestion('approve', ChatQuestionType.SingleSelect, `Allow Teenva AI to ${title}?`, {
				message: detail,
				options: [
					{ id: 'allow', label: 'Allow', value: 'allow' },
					{ id: 'deny', label: 'Deny', value: 'deny' },
				],
			}),
		], false);
		return answer?.approve === 'allow';
	}
	const choice = await vscode.window.showWarningMessage(detail, { modal: true }, 'Allow');
	return choice === 'Allow';
}

async function listWorkspaceFiles(root: string, readContent: boolean): Promise<Array<{ path: string; content: string }>> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return [];
	}
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), '{**/node_modules/**,**/.git/**,**/out/**,**/dist/**}', 2000);
	const files: Array<{ path: string; content: string }> = [];
	let reads = 0;
	for (const uri of uris) {
		let content = '';
		if (readContent && reads < 40 && !isBinaryName(uri.fsPath)) {
			try {
				const text = await readText(uri.fsPath);
				if (text.length <= 64_000) {
					content = text;
					reads++;
				}
			} catch {
				content = '';
			}
		}
		files.push({ path: uri.fsPath, content });
	}
	return files;
}

async function searchWorkspace(root: string, input: { query: string; glob?: string; path?: string }): Promise<string> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return 'No matches.';
	}
	if (input.path && !input.path.includes('..')) {
		const target = path.resolve(root, input.path);
		if (isInside(root, target)) {
			try {
				const stat = await vscode.workspace.fs.stat(vscode.Uri.file(target));
				if (stat.type === vscode.FileType.File && !isBinaryName(target)) {
					return searchLines(path.relative(root, target), await readText(target), input.query);
				}
			} catch {
				// A directory, or a missing file, falls through to the workspace search.
			}
		}
	}
	const pattern = input.glob && !input.glob.includes('..') ? input.glob : '**/*';
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, pattern), '{**/node_modules/**,**/.git/**,**/out/**,**/dist/**}', 80);
	const hits: string[] = [];
	const scope = input.path ? path.resolve(root, input.path) : root;
	for (const uri of uris) {
		if (!isInside(scope, uri.fsPath) || isBinaryName(uri.fsPath)) {
			continue;
		}
		let text = '';
		try {
			text = await readText(uri.fsPath);
		} catch {
			continue;
		}
		const lines = text.split('\n');
		for (let index = 0; index < lines.length && hits.length < 80; index++) {
			if (lines[index].includes(input.query)) {
				hits.push(`${path.relative(root, uri.fsPath)}:${index + 1}: ${lines[index].trim()}`);
			}
		}
		if (hits.length >= 80) {
			break;
		}
	}
	return hits.length > 0 ? hits.join('\n') : 'No matches.';
}

function searchLines(filePath: string, content: string, query: string): string {
	const hits: string[] = [];
	const lines = content.split('\n');
	for (let index = 0; index < lines.length && hits.length < 80; index++) {
		if (lines[index].includes(query)) {
			hits.push(`${filePath}:${index + 1}: ${lines[index].trim()}`);
		}
	}
	return hits.length > 0 ? hits.join('\n') : 'No matches.';
}

async function runArgv(file: string, args: string[], cwd: string): Promise<{ exitCode: number; output: string }> {
	try {
		const result = await execArgv(file, args, { cwd, timeout: 60_000, maxBuffer: 500_000 });
		return { exitCode: 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
	} catch (error) {
		const failed = error as { code?: number; stdout?: string; stderr?: string; message?: string };
		const output = `${failed.stdout ?? ''}${failed.stderr ?? ''}`;
		return { exitCode: typeof failed.code === 'number' ? failed.code : 1, output: output || failed.message || 'command failed' };
	}
}

function collectErrors(): Diagnostic[] {
	const diagnostics: Diagnostic[] = [];
	for (const [uri, items] of vscode.languages.getDiagnostics()) {
		for (const item of items) {
			if (item.severity === vscode.DiagnosticSeverity.Error) {
				diagnostics.push({ path: uri.fsPath, message: item.message });
			}
		}
	}
	return diagnostics;
}

async function readText(filePath: string): Promise<string> {
	const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(filePath));
	return new TextDecoder().decode(bytes);
}

function fetchWithCancellation(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1], token: vscode.CancellationToken): Promise<Response> {
	if (token.isCancellationRequested) {
		return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
	}
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	return fetch(input, { ...init, signal: controller.signal }).finally(() => subscription.dispose());
}

function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isBinaryName(filePath: string): boolean {
	return /\.(png|jpg|jpeg|gif|webp|pdf|zip|woff2?|wasm|mp4|mp3)$/i.test(filePath);
}

function positiveNumber(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

let probeRegistered = false;

/** Palette command. Reports what the endpoint answered and does not edit teenvaAi.ts. */
function registerTeenvaProbeCommand(): void {
	if (probeRegistered) {
		return;
	}
	probeRegistered = true;
	vscode.commands.registerCommand('teenva.ai.probeModel', async () => {
		const resolved = await resolveModel('teenva-ai');
		if (!resolved) {
			void vscode.window.showWarningMessage('Teenva AI: Set Up Model before probing. teenvaAi.ts was not changed.');
			return;
		}
		const result = await probeModel({
			url: resolved.url,
			modelId: resolved.modelId,
			apiKey: resolved.apiKey,
		});
		void vscode.window.showInformationMessage(result.detail);
	});
	vscode.commands.registerCommand('teenva.ai.restoreCheckpoint', async (id?: string) => {
		const count = await restoreCheckpoint(typeof id === 'string' ? id : undefined);
		if (count === undefined) {
			void vscode.window.showInformationMessage('This request has no Teenva file checkpoint. The chat transcript was left in place.');
			return false;
		}
		const files = count === 1 ? '1 file' : `${count} files`;
		void vscode.window.showInformationMessage(`Restored ${files}. The chat transcript was left in place.`);
		return true;
	});
}

registerTeenvaProbeCommand();
