/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { consultHook, recentEditSummary, requestTabCompletion, type TabEdit } from '../../../../../teenva-agent/src/index.ts';
import { createWorkspaceHook } from './workspaceHooks';

const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';
const TAB_TIMEOUT_MS = 450;
const paths = new WeakMap<vscode.InlineCompletionItem, string>();
const edits: TabEdit[] = [];
let registered = false;

interface ResolvedTeenvaModel {
	url: string;
	modelId: string;
	apiKey?: string;
}

/**
 * Ghost text for the open editor. One short completion request, not an agent turn.
 * `beforeTabFileRead` runs before the prefix is sent. `afterTabFileEdit` runs when the suggestion is accepted.
 */
export function registerTeenvaTab(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.workspace.onDidChangeTextDocument(event => {
		if (event.document.uri.scheme !== 'file') {
			return;
		}
		const now = Date.now();
		for (const change of event.contentChanges) {
			if (!change.text) {
				continue;
			}
			edits.push({ at: now, path: event.document.uri.fsPath, text: change.text.slice(0, 200) });
		}
		const cutoff = now - 60_000;
		while (edits.length > 0 && edits[0].at < cutoff) {
			edits.shift();
		}
	});
	vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, {
		async provideInlineCompletionItems(document, position, _context, token) {
			if (token.isCancellationRequested || document.uri.scheme !== 'file') {
				return [];
			}
			const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
			const hook = root ? await createWorkspaceHook(root) : undefined;
			const read = await consultHook(hook, { event: 'beforeTabFileRead', path: document.uri.fsPath, tool: 'tab' }, false);
			if (!read.proceed) {
				return [];
			}
			const resolved = await resolveModel();
			if (!resolved) {
				return [];
			}
			const offset = document.offsetAt(position);
			const text = document.getText();
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), TAB_TIMEOUT_MS);
			const subscription = token.onCancellationRequested(() => controller.abort());
			try {
				const suggestion = await requestTabCompletion({
					url: resolved.url,
					modelId: resolved.modelId,
					apiKey: resolved.apiKey,
					prefix: text.slice(0, offset),
					suffix: text.slice(offset),
					recentEdits: recentEditSummary(edits, Date.now()),
					signal: controller.signal,
				});
				if (!suggestion) {
					return [];
				}
				const item = new vscode.InlineCompletionItem(suggestion);
				paths.set(item, document.uri.fsPath);
				return [item];
			} finally {
				clearTimeout(timer);
				subscription.dispose();
			}
		},
		handleEndOfLifetime(item, reason) {
			if (reason.kind !== vscode.InlineCompletionEndOfLifeReasonKind.Accepted) {
				return;
			}
			const filePath = paths.get(item);
			const folder = filePath ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath)) : undefined;
			if (!filePath || !folder) {
				return;
			}
			void createWorkspaceHook(folder.uri.fsPath).then(hook => consultHook(hook, {
				event: 'afterTabFileEdit',
				path: filePath,
				tool: 'tab',
			}, false));
		},
	}, { displayName: 'Teenva AI', debounceDelayMs: 150 });
}

async function resolveModel(): Promise<ResolvedTeenvaModel | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND, 'teenva-ai');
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
		apiKey: typeof record.apiKey === 'string' ? record.apiKey : undefined,
	};
}

registerTeenvaTab();
