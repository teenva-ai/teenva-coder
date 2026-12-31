/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { indexSource } from '../../../../../teenva-agent/src/agent-memory/index-source.ts';
import { memoryLimits } from '../../../../../teenva-agent/src/agent-memory/limits.ts';
import { MemoryStore, stored } from '../../../../../teenva-agent/src/agent-memory/store.ts';
import { MemorySession } from '../../../../../teenva-agent/src/agent-memory/session.ts';
import type { TaskSnapshot } from '../../../../../teenva-agent/src/agent-memory/task-state.ts';
import { MAX_CACHED_FILE_CHARS, WorkspaceMemory } from '../../../../../teenva-agent/src/agent-memory/workspace.ts';
import type { IgnoreSet } from '../../../../../teenva-agent/src/code-index/ignore.ts';
import { redactSecrets } from '../../../../../teenva-agent/src/secrets.ts';
import { workspaceSessionsDir } from '../../../../../teenva-agent/src/workspace-state.ts';
import { agentMemoryMaxMB } from './agentMemorySettings';

const MAX_SESSIONS = 8;
const active = new WeakSet<MemorySession>();
const HIDDEN_TTL_MS = 10_000;

interface OpenWorkspace {
	readonly memory: WorkspaceMemory;
	readonly sessions: Map<string, MemorySession>;
	hidden: ((file: string) => Promise<boolean>) | undefined;
	readonly hiddenCache: Map<string, { value: boolean; at: number }>;
}

const workspaces = new Map<string, OpenWorkspace>();
let listening = false;

function openDocument(file: string): vscode.TextDocument | undefined {
	return (vscode.workspace?.textDocuments ?? []).find(document => document.uri.scheme === 'file' && document.uri.fsPath === file);
}

async function readText(file: string): Promise<string | undefined> {
	const document = openDocument(file);
	if (document) {
		return document.getText();
	}
	const info = await stat(file).catch(() => undefined);
	if (!info?.isFile() || info.size > MAX_CACHED_FILE_CHARS * 2) {
		return undefined;
	}
	return readFile(file, 'utf8');
}

function listen(): void {
	if (listening) {
		return;
	}
	listening = true;
	vscode.workspace?.onDidChangeWorkspaceFolders?.(event => {
		for (const folder of event.removed) {
			closeWorkspace(folder.uri.fsPath);
		}
	});
	vscode.workspace?.onDidChangeTextDocument?.(event => {
		if (event.contentChanges.length === 0 || event.document.uri.scheme !== 'file') {
			return;
		}
		for (const [root, open] of workspaces) {
			const relative = path.relative(root, event.document.uri.fsPath);
			if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
				const key = relative.split(path.sep).join('/');
				if (open.memory.files.peek(key) || open.memory.trees.peek(key)) {
					open.memory.changed(key);
				}
			}
		}
	});
	void import('./workspaceSearchIndex').then(({ onWorkspaceIndexChange }) => {
		onWorkspaceIndexChange((root, paths) => {
			const memory = workspaces.get(root)?.memory;
			if (!memory) {
				return;
			}
			if (!paths) {
				memory.changed();
				return;
			}
			for (const file of paths) {
				memory.changed(file);
			}
		});
	}).catch(() => undefined);
}

function closeWorkspace(root: string): void {
	const open = workspaces.get(root);
	if (open) {
		for (const [id, session] of open.sessions) {
			keep(session, id);
		}
		open.memory.dispose();
		open.sessions.clear();
		workspaces.delete(root);
	}
}

function openWorkspace(root: string): OpenWorkspace {
	const known = workspaces.get(root);
	if (known) {
		return known;
	}
	listen();
	let ignore: IgnoreSet | undefined;
	const open: OpenWorkspace = {
		sessions: new Map(),
		hidden: undefined,
		hiddenCache: new Map(),
		memory: new WorkspaceMemory(root, {
			read: file => readText(path.join(root, file)),
			stamp: async file => {
				const absolute = path.join(root, file);
				const document = openDocument(absolute);
				if (document) {
					return `doc:${document.version}`;
				}
				const info = await stat(absolute);
				return `${info.size}:${info.mtimeMs}:${info.ino}`;
			},
			ignore: () => ignore,
			hidden: async file => {
				if (!open.hidden) {
					return false;
				}
				const cached = open.hiddenCache.get(file);
				if (cached && Date.now() - cached.at < HIDDEN_TTL_MS) {
					return cached.value;
				}
				const value = await open.hidden(path.join(root, file));
				if (open.hiddenCache.size > 2_000) {
					open.hiddenCache.clear();
				}
				open.hiddenCache.set(file, { value, at: Date.now() });
				return value;
			},
		}, memoryLimits(agentMemoryMaxMB()).workspace, MemoryStore.open(root)),
	};
	workspaces.set(root, open);
	void import('./workspaceSearchIndex').then(async index => {
		const store = await index.ensureWorkspaceCodeIndex(root);
		if (workspaces.get(root) !== open) {
			return;
		}
		ignore = index.workspaceIgnoreSet(root);
		open.memory.attach(indexSource(store));
		await open.memory.warm();
	}).catch(() => undefined);
	return open;
}

function snapshotPath(root: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(root), `${sessionId.replace(/[^\w.-]/g, '_')}.task.json`);
}

/** The memory of one chat. Undefined without a workspace or a chat. */
export function agentMemoryFor(root: string | undefined, sessionId: string): MemorySession | undefined {
	if (!root || !sessionId) {
		return undefined;
	}
	const open = openWorkspace(root);
	let session = open.sessions.get(sessionId);
	if (session) {
		open.sessions.delete(sessionId);
	} else {
		session = new MemorySession(open.memory, undefined, sessionId);
	}
	open.sessions.set(sessionId, session);
	active.add(session);
	for (const [id, idle] of [...open.sessions]) {
		if (open.sessions.size <= MAX_SESSIONS) {
			break;
		}
		if (!active.has(idle)) {
			keep(idle, id);
			open.sessions.delete(id);
		}
	}
	return session;
}

/** Files excluded from chat are never loaded into the memory. */
export function setAgentMemoryExclusion(root: string, hidden: (file: string) => Promise<boolean>): void {
	const open = workspaces.get(root);
	if (open) {
		open.hidden = hidden;
		open.hiddenCache.clear();
	}
}

/** Continues the task of a reopened chat. */
export async function restoreAgentMemory(session: MemorySession, sessionId: string): Promise<void> {
	if (session.task.request) {
		return;
	}
	const saved = stored(session.workspace.store, db => db.task<Partial<TaskSnapshot>>(sessionId), undefined);
	if (saved) {
		session.task.restore(saved);
		return;
	}
	try {
		session.task.restore(JSON.parse(await readFile(snapshotPath(session.workspace.root, sessionId), 'utf8')) as Partial<TaskSnapshot>);
	} catch {
		// A new chat has no snapshot.
	}
}

function redacted(session: MemorySession): TaskSnapshot {
	const snapshot = session.task.snapshot();
	return {
		...snapshot,
		request: redactSecrets(snapshot.request),
		corrections: snapshot.corrections.map(redactSecrets),
		steps: snapshot.steps.map(step => ({ ...step, text: redactSecrets(step.text) })),
		searches: snapshot.searches?.map(search => ({ ...search, query: redactSecrets(search.query) })),
	};
}

function keep(session: MemorySession, sessionId: string): boolean {
	if (!session.task.request) {
		return false;
	}
	return stored(session.workspace.store, db => {
		db.putTask(sessionId, redacted(session));
		return true;
	}, false);
}

/** The turn of this chat is over. */
export function idleAgentMemory(session: MemorySession): void {
	active.delete(session);
}

export async function saveAgentMemory(session: MemorySession, sessionId: string): Promise<void> {
	active.delete(session);
	if (!session.task.request || keep(session, sessionId)) {
		return;
	}
	const file = snapshotPath(session.workspace.root, sessionId);
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, JSON.stringify(redacted(session)), 'utf8');
	} catch {
		// The snapshot is a convenience.
	}
}

/** Bytes the memory of this workspace uses now. Frees what is above the limit. */
export function enforceAgentMemory(root: string): number {
	const open = workspaces.get(root);
	if (!open) {
		return 0;
	}
	open.memory.enforce();
	const limit = memoryLimits(agentMemoryMaxMB()).tasks;
	const sessions = [...open.sessions.values()];
	let used = sessions.reduce((sum, session) => sum + session.task.bytes, 0);
	for (const [id, session] of [...open.sessions]) {
		if (used > limit && !active.has(session) && keep(session, id)) {
			open.sessions.delete(id);
			used -= session.task.bytes;
		}
	}
	for (const session of open.sessions.values()) {
		if (used <= limit) {
			break;
		}
		const before = session.task.bytes;
		session.trim();
		used -= before - session.task.bytes;
	}
	return open.memory.bytes + used;
}

/** Indexes a file the agent just edited. */
export async function refreshAgentMemoryFile(root: string, relative: string): Promise<void> {
	try {
		const text = await readText(path.join(root, relative));
		if (text !== undefined) {
			const { reindexWorkspaceFile } = await import('./workspaceSearchIndex');
			await reindexWorkspaceFile(root, relative, text);
		}
	} catch {
		// The watcher indexes it later.
	}
}

/** Frees the task state of a closed chat. */
export function releaseAgentMemory(sessionId: string): void {
	for (const open of workspaces.values()) {
		const session = open.sessions.get(sessionId);
		if (session) {
			keep(session, sessionId);
		}
		open.sessions.delete(sessionId);
	}
}

/** For tests. */
export function resetAgentMemory(): void {
	for (const root of [...workspaces.keys()]) {
		closeWorkspace(root);
	}
}
