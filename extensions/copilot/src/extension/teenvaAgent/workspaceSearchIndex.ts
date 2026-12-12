/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import { describeSearchIndex, emptyStoredIndex, searchIndexFromStored, serializeStoredIndex, upsertStoredFile, type SearchIndex, type StoredSearchIndex } from '../../../../../teenva-agent/src/index.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { formatHashedQuestionHits, isHashedSearchQuestion } from './hashedQuestionRank';

const MAX_FILES = 40;
const MAX_CHARS = 24_000;

let stored: StoredSearchIndex = emptyStoredIndex();
let builtFor: string | undefined;
let listening = false;

/** Hashed embedding index for the open folder, stored at `.teenva/search-index.json`. */
export async function loadWorkspaceSearchIndex(root: string): Promise<SearchIndex> {
	ensureSaveListener();
	if (builtFor !== root) {
		stored = emptyStoredIndex();
		builtFor = root;
		await buildIndex(root);
		await writeStored(root);
	}
	return searchIndexFromStored(stored);
}

export function workspaceSearchIndexStatus(root: string | undefined): string {
	if (!root || builtFor !== root) {
		return 'Index: empty. Search is lexical.';
	}
	return describeSearchIndex(searchIndexFromStored(stored));
}

/**
 * Hits to prepend to grep when the Copilot loop is on, the query is a question,
 * and the stored index passes `resolveSearchKind`. Otherwise undefined, so grep
 * stays lexical. The index is the local 40-file hash, not a GPU embedding.
 */
export async function hashedQuestionHits(query: string, root: string | undefined): Promise<string | undefined> {
	if (!isHashedSearchQuestion(query) || !useCopilotAgentLoop() || !root) {
		return undefined;
	}
	try {
		const index = await loadWorkspaceSearchIndex(root);
		return formatHashedQuestionHits(query, index);
	} catch {
		return undefined;
	}
}

function ensureSaveListener(): void {
	if (listening) {
		return;
	}
	listening = true;
	vscode.workspace.onDidSaveTextDocument(document => {
		if (document.uri.scheme !== 'file' || !builtFor) {
			return;
		}
		const relative = path.relative(builtFor, document.uri.fsPath);
		if (relative.startsWith('..') || path.isAbsolute(relative) || relative === '.teenva/search-index.json') {
			return;
		}
		stored = upsertStoredFile(stored, relative, document.getText().slice(0, MAX_CHARS));
		stored = capStoredFiles(stored, relative);
		const root = builtFor;
		void writeStored(root);
	});
	vscode.commands.registerCommand('teenva.ai.searchIndexStatus', async () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (root) {
			await loadWorkspaceSearchIndex(root);
		}
		void vscode.window.showInformationMessage(workspaceSearchIndexStatus(root));
	});
}

async function buildIndex(root: string): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		stored = emptyStoredIndex();
		return;
	}
	const uris = await vscode.workspace.findFiles(
		new vscode.RelativePattern(folder, '**/*.{ts,tsx,js,jsx,py,go,rs,java,md}'),
		'{**/node_modules/**,**/.git/**,**/.teenva/**,**/out/**,**/dist/**,**/build/**}',
		MAX_FILES,
	);
	let next = emptyStoredIndex();
	for (const uri of uris) {
		const relative = path.relative(root, uri.fsPath);
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			continue;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			const text = new TextDecoder().decode(bytes).slice(0, MAX_CHARS);
			next = upsertStoredFile(next, relative, text);
		} catch {
			next = upsertStoredFile(next, relative, '');
		}
	}
	stored = next;
}

async function writeStored(root: string): Promise<void> {
	try {
		const dir = vscode.Uri.joinPath(vscode.Uri.file(root), '.teenva');
		await vscode.workspace.fs.createDirectory(dir);
		const uri = vscode.Uri.joinPath(dir, 'search-index.json');
		await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(serializeStoredIndex(stored)));
	} catch {
		return;
	}
}

function capStoredFiles(index: StoredSearchIndex, keep: string): StoredSearchIndex {
	const paths = Object.keys(index.files);
	if (paths.length <= MAX_FILES) {
		return index;
	}
	const files = Object.fromEntries(Object.entries(index.files));
	for (const filePath of paths) {
		if (Object.keys(files).length <= MAX_FILES) {
			break;
		}
		if (filePath !== keep) {
			delete files[filePath];
		}
	}
	return { embedder: index.embedder, files };
}
