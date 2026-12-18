/**
 * ui_lint and find_components: the standalone runtime's read-only UI tools, offered in the editor chat as well.
 * Both only read the workspace (through a small read-only TeenvaHost), so they stay available in ask and plan mode.
 * Switches: TEENVA_UI_LINT=0 and TEENVA_FIND_COMPONENTS=0.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { shouldExcludePath, vscodeExcludeGlob } from '../../../../../../teenva-agent/src/code-index/ignore.ts';
import { findComponentsTool } from '../../../../../../teenva-agent/src/components-tool.ts';
import { isDesignTokenPath } from '../../../../../../teenva-agent/src/design-tokens.ts';
import { toolSwitchOn } from '../../../../../../teenva-agent/src/tool-definitions.ts';
import { resolveInWorkspace } from '../../../../../../teenva-agent/src/tools.ts';
import { TtlCache } from '../../../../../../teenva-agent/src/ttl-cache.ts';
import type { TeenvaHost } from '../../../../../../teenva-agent/src/types.ts';
import { uiLintTool } from '../../../../../../teenva-agent/src/ui-lint-tool.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { textResult, toolOff, workspaceRoot } from './support';

/** Files listed for the agent tools, and the per-file size above which a file is skipped. */
export const UI_LIST_FILE_CAP = 4_000;
export const UI_FILE_MAX_BYTES = 300_000;
export const UI_LIST_TTL_MS = 30_000;
const READ_BATCH = 16;

const UI_GLOB = '**/*.{tsx,jsx,ts,js,mjs,cjs,svelte,vue,css,scss,sass,less,pcss,json}';
const EXCLUDE = vscodeExcludeGlob(['**/.teenva/**']);

type ListedFile = { path: string; content: string };
const listCache = new TtlCache<ListedFile[]>(UI_LIST_TTL_MS);

/** For tests. */
export function resetUiToolCachesForTests(): void {
	listCache.clear();
}

function relativeTo(root: string, fsPath: string): string | undefined {
	const relative = path.relative(root, fsPath).replace(/\\/g, '/');
	return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : undefined;
}

async function listWorkspaceUiFiles(root: string): Promise<ListedFile[]> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return [];
	}
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, UI_GLOB), EXCLUDE, UI_LIST_FILE_CAP * 2);
	const entries: Array<{ uri: vscode.Uri; relative: string }> = [];
	for (const uri of uris) {
		const relative = relativeTo(root, uri.fsPath);
		if (!relative || shouldExcludePath(relative)) {
			continue;
		}
		// A JSON file is only useful as a token file. Skip the rest (lockfiles, package.json, data) before reading.
		if (relative.toLowerCase().endsWith('.json') && !isDesignTokenPath(relative)) {
			continue;
		}
		entries.push({ uri, relative });
		if (entries.length >= UI_LIST_FILE_CAP) {
			break;
		}
	}
	const files: ListedFile[] = [];
	for (let offset = 0; offset < entries.length; offset += READ_BATCH) {
		const loaded = await Promise.all(entries.slice(offset, offset + READ_BATCH).map(async entry => {
			try {
				const bytes = await vscode.workspace.fs.readFile(entry.uri);
				return bytes.byteLength > UI_FILE_MAX_BYTES ? undefined : { path: entry.relative, content: Buffer.from(bytes).toString('utf8') };
			} catch {
				return undefined;
			}
		}));
		for (const file of loaded) {
			if (file) {
				files.push(file);
			}
		}
	}
	return files;
}

/** A read-only host over the open folder. Writes, commands and checkpoints are refused. */
export function createUiReadHost(root: string): TeenvaHost {
	const refuse = async (): Promise<never> => {
		throw new Error('This host is read-only.');
	};
	const host: Partial<TeenvaHost> = {
		workspaceRoot: root,
		async readFile(file: string): Promise<string> {
			const resolved = resolveInWorkspace(root, file);
			if (typeof resolved !== 'string') {
				throw new Error(resolved.error);
			}
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(resolved));
			return Buffer.from(bytes).toString('utf8');
		},
		listFiles: () => listCache.get(root, () => listWorkspaceUiFiles(root)),
		async fileExists(file: string): Promise<boolean> {
			const resolved = resolveInWorkspace(root, file);
			if (typeof resolved !== 'string') {
				return false;
			}
			try {
				await vscode.workspace.fs.stat(vscode.Uri.file(resolved));
				return true;
			} catch {
				return false;
			}
		},
		writeFile: refuse,
		deleteFile: refuse,
		search: refuse,
		runCommand: refuse,
		checkpoint: refuse,
		restore: refuse,
	};
	return host as TeenvaHost;
}

type UiToolName = 'ui_lint' | 'find_components';

function switchOffText(name: UiToolName): string {
	return `${name} is turned off (${name === 'ui_lint' ? 'TEENVA_UI_LINT' : 'TEENVA_FIND_COMPONENTS'}=0).`;
}

async function runUiTool(name: UiToolName, input: object | undefined, token: CancellationToken): Promise<LanguageModelToolResult> {
	const off = toolOff(name);
	if (off) {
		return off;
	}
	if (!toolSwitchOn(name)) {
		return textResult(switchOffText(name));
	}
	const root = workspaceRoot();
	if (!root) {
		return textResult(`Open a folder before using ${name}.`);
	}
	const record = (input ?? {}) as Record<string, unknown>;
	try {
		const host = createUiReadHost(root);
		const outcome = name === 'ui_lint' ? await uiLintTool(record, host) : await findComponentsTool(record, host);
		if (token?.isCancellationRequested) {
			return textResult(`${name} was cancelled.`);
		}
		return textResult(outcome.output);
	} catch (error) {
		return textResult(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

interface IUiLintParams { path?: string; text?: string; kind?: 'css' | 'tailwind' | 'jsx' }
interface IFindComponentsParams { query?: string; dir?: string; limit?: number }

class UiLintTool implements ICopilotTool<IUiLintParams> {
	public static readonly toolName: ToolName = 'ui_lint' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IUiLintParams>, _token: CancellationToken): PreparedToolInvocation {
		const target = options.input?.path?.trim();
		return { invocationMessage: target ? `Checking ${target.length > 80 ? `…${target.slice(-79)}` : target} against the design tokens` : 'Checking UI code against the design tokens' };
	}

	invoke(options: LanguageModelToolInvocationOptions<IUiLintParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		return runUiTool('ui_lint', options.input, token);
	}
}

class FindComponentsTool implements ICopilotTool<IFindComponentsParams> {
	public static readonly toolName: ToolName = 'find_components' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IFindComponentsParams>, _token: CancellationToken): PreparedToolInvocation {
		const query = options.input?.query?.trim();
		return { invocationMessage: query ? `Finding components for ${query.length > 80 ? `${query.slice(0, 79)}…` : query}` : 'Listing UI components' };
	}

	invoke(options: LanguageModelToolInvocationOptions<IFindComponentsParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		return runUiTool('find_components', options.input, token);
	}
}

ToolRegistry.registerTool(UiLintTool);
ToolRegistry.registerTool(FindComponentsTool);
