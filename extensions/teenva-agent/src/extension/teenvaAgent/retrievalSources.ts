/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import type { OutlineLine } from '../../../../../teenva-agent/src/code-index/context-pack.ts';
import type { CodeIndexStore } from '../../../../../teenva-agent/src/code-index/store.ts';
import { normalizeActivePaths } from '../../../../../teenva-agent/src/code-index/query-class.ts';

/** Source files larger than this are not read for snippets. */
const MAX_SOURCE_BYTES = 1_500_000;
const MAX_ACTIVE_PATHS = 12;

/**
 * Lines of source for the packer. Files are loaded asynchronously first (`load`), then `readSpan` answers
 * synchronously, which is what the pure packer expects. Text open in an editor wins over the file on disk, so
 * unsaved edits are what the model sees.
 */
export class SourceLines {
	private readonly files = new Map<string, string[] | null>();

	constructor(private readonly root: string) { }

	async load(paths: Iterable<string>): Promise<void> {
		const pending = [...new Set(paths)].filter(item => !this.files.has(item)).slice(0, 40);
		await Promise.all(pending.map(async relative => {
			this.files.set(relative, await this.read(relative));
		}));
	}

	readSpan = (relative: string, start: number, end: number): string | undefined => {
		const lines = this.files.get(relative);
		if (!lines) {
			return undefined;
		}
		return lines.slice(Math.max(0, start - 1), Math.max(0, end)).join('\n');
	};

	private async read(relative: string): Promise<string[] | null> {
		const absolute = path.join(this.root, relative);
		try {
			const open = vscode.workspace.textDocuments.find(document => document.uri.scheme === 'file' && document.uri.fsPath === absolute);
			if (open) {
				return open.getText().split(/\r?\n/);
			}
			const uri = vscode.Uri.file(absolute);
			const stat = await vscode.workspace.fs.stat(uri);
			if (stat.size > MAX_SOURCE_BYTES) {
				return null;
			}
			return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)).split(/\r?\n/);
		} catch {
			return null;
		}
	}
}

/** Declarations of a file for the signatures-only section. */
export function outlineFor(index: CodeIndexStore): (relative: string) => OutlineLine[] {
	return relative => {
		try {
			return index.intel.outline(relative)
				.filter(symbol => symbol.parent === '' || symbol.exported)
				.map(symbol => ({ startLine: symbol.startLine, text: symbol.signature || `${symbol.kind} ${symbol.name}` }));
		} catch {
			return [];
		}
	};
}

/** The files open in the editor, active one first, as workspace-relative paths for `CodeIndexQueryOptions.activePaths`. */
export function activeEditorPaths(root: string): string[] {
	const found: string[] = [];
	try {
		const active = vscode.window.activeTextEditor?.document.uri;
		if (active?.scheme === 'file') {
			found.push(active.fsPath);
		}
		for (const group of vscode.window.tabGroups?.all ?? []) {
			for (const tab of group.tabs) {
				const input = tab.input as { uri?: vscode.Uri } | undefined;
				if (input?.uri?.scheme === 'file') {
					found.push(input.uri.fsPath);
				}
			}
		}
	} catch {
		// No window (tests, remote host starting up): no hint.
	}
	return normalizeActivePaths(found, root).slice(0, MAX_ACTIVE_PATHS);
}
