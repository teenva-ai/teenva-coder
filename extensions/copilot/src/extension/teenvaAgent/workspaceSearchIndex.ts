/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import {
	CodeIndexStore,
	codeIndexDbPath,
	loadIgnoreFromFiles,
	recordRetrievalLatency,
	shouldExcludePath,
	vscodeExcludeGlob,
	type CodeIndexHit,
	type CodeIndexUpsertResult,
	type IgnoreSet,
} from '../../../../../teenva-agent/src/index.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { queueCodeIndexSync } from './codeIndexSync';

const FILE_SCAN_CAP = 12_000;
const MAX_CHARS = 48_000;
const SOURCE_GLOBS = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,kt,swift,rb,php,cs,cpp,c,h,md,sql,prisma,yml,yaml,env,example,svelte,vue}';
const EXCLUDE = vscodeExcludeGlob(['**/.teenva/**']);

let store: CodeIndexStore | undefined;
let builtFor: string | undefined;
let listening = false;
let building: Promise<void> | undefined;
let ignoreSet: IgnoreSet | undefined;
let gitTimer: ReturnType<typeof setTimeout> | undefined;

/** Incremental SQLite code index at `.teenva/index/code.sqlite`. */
export async function ensureWorkspaceCodeIndex(root: string): Promise<CodeIndexStore> {
	ensureSaveListener();
	if (store && builtFor === root) {
		return store;
	}
	if (building) {
		await building;
		if (store && builtFor === root) {
			return store;
		}
	}
	building = (async () => {
		store?.close();
		store = CodeIndexStore.openWorkspace(root);
		builtFor = root;
		ignoreSet = await loadWorkspaceIgnore(root);
		await buildIndex(root, store);
		scheduleGitDiffRefresh(root);
		void store.backfillNeural(60).catch(() => undefined);
	})();
	try {
		await building;
	} finally {
		building = undefined;
	}
	if (!store) {
		throw new Error('Code index failed to open');
	}
	return store;
}

/** @deprecated Prefer ensureWorkspaceCodeIndex; kept for older call sites. */
export async function loadWorkspaceSearchIndex(root: string): Promise<{ trustworthy: boolean; chunks: unknown[] }> {
	const index = await ensureWorkspaceCodeIndex(root);
	return { trustworthy: index.fileCount() > 0, chunks: [] };
}

export function workspaceSearchIndexStatus(root: string | undefined): string {
	if (!root || builtFor !== root || !store) {
		return 'Index: empty. Open a folder to build .teenva/index/code.sqlite.';
	}
	const neural = store.vectorStore.count();
	return `Index: ${store.fileCount()} files at ${codeIndexDbPath(root)} (path+symbol+fts+hash+graph+ref+neural; ${neural} vectors).`;
}

/**
 * Local code-index hits to prepend to grep. Uses path, symbol, FTS, hash,
 * import-graph, and ref lanes. Falls back to backend only when the local DB is empty.
 */
export async function hashedQuestionHits(query: string, root: string | undefined): Promise<string | undefined> {
	if (!useCopilotAgentLoop() || !root || !query.trim()) {
		return undefined;
	}
	try {
		const index = await ensureWorkspaceCodeIndex(root);
		const result = await index.queryAsync(query, 12);
		void recordRetrievalLatency(root, {
			latencyMs: result.latencyMs ?? 0,
			hitCount: result.hits.length,
			fileCount: result.fileCount,
			source: result.source,
			note: result.note,
		});
		if (result.hits.length === 0 && index.fileCount() === 0) {
			const remote = await queryRemoteCodeIndex(root, query);
			if (remote) {
				return remote;
			}
		}
		if (result.hits.length === 0) {
			return undefined;
		}
		const reranked = await maybeRemoteRerank(root, query, result.hits);
		const hits = reranked ?? result.hits;
		const note = reranked
			? `${result.note.replace(/\.$/, '')}+remote-rerank.`
			: result.note;
		return formatCodeIndexHits(note, hits);
	} catch {
		return undefined;
	}
}

export function formatCodeIndexHits(note: string, hits: readonly CodeIndexHit[]): string {
	const lines = hits.map(hit => `${hit.path}:${hit.startLine}: [${hit.lane}] ${hit.symbol}`);
	return `${note}\n${lines.join('\n')}`;
}

async function queryRemoteCodeIndex(root: string, query: string): Promise<string | undefined> {
	try {
		const { queryCodeIndexRemote } = await import('./codeIndexSync');
		return await queryCodeIndexRemote(root, query);
	} catch {
		return undefined;
	}
}

async function maybeRemoteRerank(
	root: string,
	query: string,
	hits: readonly CodeIndexHit[],
): Promise<CodeIndexHit[] | undefined> {
	try {
		const { rerankCodeIndexRemote } = await import('./codeIndexSync');
		return await rerankCodeIndexRemote(root, query, hits, 12);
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
		if (document.uri.scheme !== 'file' || !builtFor || !store) {
			return;
		}
		const relative = path.relative(builtFor, document.uri.fsPath);
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			return;
		}
		const normalized = relative.split(path.sep).join('/');
		if (shouldExcludePath(normalized, ignoreSet)) {
			return;
		}
		const base = path.basename(normalized).toLowerCase();
		if (base === '.gitignore' || base === '.teenvaignore') {
			void reloadIgnoreAndRefresh(builtFor);
			return;
		}
		const root = builtFor;
		const index = store;
		void index.upsertFileAsync(normalized, document.getText().slice(0, MAX_CHARS), document.version).then(result => {
			if (result.changed && builtFor === root && store === index) {
				queueCodeIndexSync(root, [result]);
			}
		}).catch(() => {
			const result = index.upsertFile(normalized, document.getText().slice(0, MAX_CHARS), document.version);
			if (result.changed && builtFor === root && store === index) {
				queueCodeIndexSync(root, [result]);
			}
		});
		scheduleGitDiffRefresh(root);
	});
	vscode.commands.registerCommand('teenva.ai.searchIndexStatus', async () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (root) {
			await ensureWorkspaceCodeIndex(root);
		}
		void vscode.window.showInformationMessage(workspaceSearchIndexStatus(root));
	});
}

async function buildIndex(root: string, index: CodeIndexStore): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		return;
	}
	const uris = await vscode.workspace.findFiles(
		new vscode.RelativePattern(folder, SOURCE_GLOBS),
		EXCLUDE,
		FILE_SCAN_CAP,
	);
	const kept: string[] = [];
	const changed: CodeIndexUpsertResult[] = [];
	for (const uri of uris) {
		const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
		if (relative.startsWith('..') || path.isAbsolute(relative) || shouldExcludePath(relative, ignoreSet)) {
			continue;
		}
		kept.push(relative);
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			const text = new TextDecoder().decode(bytes).slice(0, MAX_CHARS);
			const result = await index.upsertFileAsync(relative, text);
			if (result.changed) {
				changed.push(result);
			}
		} catch {
			continue;
		}
	}
	// Also index env example files that may not match SOURCE_GLOBS basename rules.
	for (const name of ['.env.example', '.env.sample', '.env.template']) {
		const uri = vscode.Uri.file(path.join(root, name));
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			const relative = name;
			kept.push(relative);
			const text = new TextDecoder().decode(bytes).slice(0, MAX_CHARS);
			const result = await index.upsertFileAsync(relative, text);
			if (result.changed) {
				changed.push(result);
			}
		} catch {
			// missing is fine
		}
	}
	index.removeMissing(kept);
	if (changed.length > 0) {
		queueCodeIndexSync(root, changed);
	}
}

async function loadWorkspaceIgnore(root: string): Promise<IgnoreSet> {
	const contents: Array<{ path: string; content: string }> = [];
	const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.fsPath === root) ?? vscode.workspace.workspaceFolders?.[0];
	if (folder) {
		const uris = await vscode.workspace.findFiles(
			new vscode.RelativePattern(folder, '**/{.gitignore,.teenvaignore}'),
			EXCLUDE,
			80,
		);
		for (const uri of uris) {
			const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
			if (relative.startsWith('..')) {
				continue;
			}
			try {
				const bytes = await vscode.workspace.fs.readFile(uri);
				contents.push({ path: relative || path.basename(uri.fsPath), content: new TextDecoder().decode(bytes) });
			} catch {
				continue;
			}
		}
	}
	if (contents.length === 0) {
		for (const name of ['.gitignore', '.teenvaignore']) {
			try {
				const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(root, name)));
				contents.push({ path: name, content: new TextDecoder().decode(bytes) });
			} catch {
				// optional
			}
		}
	}
	return loadIgnoreFromFiles(contents);
}

async function reloadIgnoreAndRefresh(root: string): Promise<void> {
	ignoreSet = await loadWorkspaceIgnore(root);
	if (store && builtFor === root) {
		await buildIndex(root, store);
	}
}

function scheduleGitDiffRefresh(root: string): void {
	if (gitTimer) {
		clearTimeout(gitTimer);
	}
	gitTimer = setTimeout(() => {
		gitTimer = undefined;
		void refreshFromGitDiff(root);
	}, 4_000);
}

/** Re-index files touched in the working tree / HEAD diff. */
async function refreshFromGitDiff(root: string): Promise<void> {
	if (!store || builtFor !== root) {
		return;
	}
	const index = store;
	let paths: string[] = [];
	try {
		paths = await gitChangedPaths(root);
	} catch {
		return;
	}
	const changed: CodeIndexUpsertResult[] = [];
	for (const relative of paths.slice(0, 400)) {
		if (shouldExcludePath(relative, ignoreSet)) {
			continue;
		}
		const uri = vscode.Uri.file(path.join(root, relative));
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			const text = new TextDecoder().decode(bytes).slice(0, MAX_CHARS);
			const result = await index.upsertFileAsync(relative, text);
			if (result.changed) {
				changed.push(result);
			}
		} catch {
			index.removeFile(relative);
		}
	}
	if (changed.length > 0) {
		queueCodeIndexSync(root, changed);
	}
}

async function gitChangedPaths(root: string): Promise<string[]> {
	const { execFile } = await import('node:child_process');
	const { promisify } = await import('node:util');
	const execFileAsync = promisify(execFile);
	const run = async (args: string[]) => {
		const { stdout } = await execFileAsync('git', args, { cwd: root, maxBuffer: 2_000_000 });
		return stdout
			.split('\n')
			.map(line => line.trim())
			.filter(Boolean)
			.map(line => line.replace(/\\/g, '/'));
	};
	const [diff, untracked] = await Promise.all([
		run(['diff', '--name-only', 'HEAD']).catch(() => run(['diff', '--name-only']).catch(() => [])),
		run(['ls-files', '--others', '--exclude-standard']).catch(() => []),
	]);
	return [...new Set([...diff, ...untracked])];
}
