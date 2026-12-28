/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { filesToRestore, findNewWorkspaceFiles, restoreSideEffectWarning, type CheckpointFile, type TerminalRun } from '../../../../../teenva-agent/src/index.ts';
import { checkpointSideEffectsEnabled } from './codingAgentGuardSettings';

interface CheckpointEntry {
	root: string;
	requestId?: string;
	files: Map<string, string | null>;
	/** Terminal commands run after the checkpoint. A restore does not undo what they did. */
	runs: TerminalRun[];
	/** Epoch milliseconds. Files created after it and not in the snapshot are reported on restore. */
	createdAt: number;
}

/** Enough to cover a long session, small enough that the manifest stays small. */
const MAX_RECORDED_RUNS = 200;
const MAX_COMMAND_LENGTH = 2000;
/** File timestamps can lag the clock by a few milliseconds. A second of slack keeps a file made just after the snapshot in. */
const FILE_TIME_SLACK_MS = 1000;

interface CheckpointManifest {
	root: string;
	requestId?: string;
	files: Array<{ path: string; missing: boolean; blob?: string }>;
	runs?: TerminalRun[];
	createdAt?: number;
}

const ledger = new Map<string, CheckpointEntry>();
const byRequest = new Map<string, string>();
let latestCheckpointId: string | undefined;
let persistChain: Promise<void> = Promise.resolve();

const storeRoot = path.join(homedir(), '.teenvacoder', 'checkpoints');

export function beginCheckpoint(root: string, requestId: string | undefined): { id: string; files: Map<string, string | null> } {
	const id = `teenva-${Date.now().toString(36)}-${ledger.size + 1}`;
	const files = new Map<string, string | null>();
	ledger.set(id, { root, requestId, files, runs: [], createdAt: Date.now() });
	if (requestId) {
		byRequest.set(requestId, id);
	}
	latestCheckpointId = id;
	return { id, files };
}

export function checkpointFileCount(id: string): number {
	return ledger.get(id)?.files.size ?? 0;
}

/**
 * Notes a terminal command run after the checkpoint. Only the latest-known checkpoint of the run can be given, so a
 * command run before the first edit (no checkpoint yet) is never recorded: nothing was snapshotted before it.
 */
export function recordTerminalRun(id: string | undefined, run: TerminalRun): void {
	const entry = id ? ledger.get(id) : undefined;
	const command = run.command.trim();
	if (!id || !entry || !command) {
		return;
	}
	if (entry.runs.length >= MAX_RECORDED_RUNS) {
		entry.runs.shift();
	}
	entry.runs.push({ command: command.slice(0, MAX_COMMAND_LENGTH), cwd: run.cwd });
	if (entry.files.size > 0) {
		persistChain = persistChain.then(() => writeManifest(id, entry), () => writeManifest(id, entry)).catch(() => undefined);
	}
}

export function checkpointTerminalRuns(id: string): readonly TerminalRun[] {
	return ledger.get(id)?.runs ?? [];
}

export async function persistCheckpoint(id: string): Promise<void> {
	const entry = ledger.get(id);
	if (!entry || entry.files.size === 0) {
		return;
	}
	persistChain = persistChain.then(() => writeCheckpoint(id, entry), () => writeCheckpoint(id, entry));
	try {
		await persistChain;
	} catch {
		// The in-memory checkpoint can still restore during this session.
	}
}

export interface RestoreReport {
	restored: number;
	/** Present when terminal commands or new files lie outside what the restore could revert. */
	warning?: string;
}

/** Writes the checkpoint's files back. Returns how many files were restored, or undefined when the id is unknown. */
export async function restoreCheckpoint(idOrRequest: string | undefined): Promise<number | undefined> {
	return (await restoreCheckpointReport(idOrRequest))?.restored;
}

/**
 * Same restore, plus a warning for what it cannot undo: terminal commands run since the checkpoint (installs,
 * migrations, builds, git) and new files that are not in the snapshot. A warning only. Nothing else is touched.
 */
export async function restoreCheckpointReport(idOrRequest: string | undefined): Promise<RestoreReport | undefined> {
	const key = idOrRequest && idOrRequest.length > 0 ? idOrRequest : latestCheckpointId ?? await readLatestId();
	if (!key) {
		return undefined;
	}
	const id = ledger.has(key) ? key : byRequest.get(key) ?? key;
	let entry = ledger.get(id);
	if (!entry) {
		entry = await readCheckpoint(id);
	}
	if (!entry) {
		return undefined;
	}
	const files = filesToRestore(entry.root, snapshotFiles(entry));
	for (const file of files) {
		const uri = vscode.Uri.file(file.path);
		if (file.content === null) {
			try {
				await vscode.workspace.fs.delete(uri);
			} catch {
				// The created file is already gone.
			}
		} else {
			await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(file.content));
		}
	}
	return { restored: files.length, warning: await sideEffectWarning(entry, files.length) };
}

async function sideEffectWarning(entry: CheckpointEntry, restored: number): Promise<string | undefined> {
	if (!checkpointSideEffectsEnabled()) {
		return undefined;
	}
	try {
		let newFiles: string[] = [];
		try {
			newFiles = await findNewWorkspaceFiles(entry.root, { snapshot: new Set(entry.files.keys()), since: entry.createdAt - FILE_TIME_SLACK_MS });
		} catch {
			newFiles = [];
		}
		return restoreSideEffectWarning({ restored, runs: entry.runs, newFiles, root: entry.root });
	} catch {
		return undefined;
	}
}

function snapshotFiles(entry: CheckpointEntry): CheckpointFile[] {
	return [...entry.files].map(([filePath, content]) => ({ path: filePath, content }));
}

async function writeCheckpoint(id: string, entry: CheckpointEntry): Promise<void> {
	const dir = path.join(storeRoot, id);
	await mkdir(dir, { recursive: true });
	const files: CheckpointManifest['files'] = [];
	let index = 0;
	for (const [filePath, content] of entry.files) {
		if (content === null) {
			files.push({ path: filePath, missing: true });
			continue;
		}
		const blob = String(index);
		index++;
		await writeFile(path.join(dir, blob), content, 'utf8');
		files.push({ path: filePath, missing: false, blob });
	}
	await writeManifestFile(dir, entry, files);
	await writeIndex(id, entry.requestId);
}

/** Rewrites only the manifest, for runs recorded after the blobs were written. Blob names follow file order. */
async function writeManifest(id: string, entry: CheckpointEntry): Promise<void> {
	const dir = path.join(storeRoot, id);
	await mkdir(dir, { recursive: true });
	const files: CheckpointManifest['files'] = [];
	let index = 0;
	for (const [filePath, content] of entry.files) {
		if (content === null) {
			files.push({ path: filePath, missing: true });
			continue;
		}
		files.push({ path: filePath, missing: false, blob: String(index) });
		index++;
	}
	await writeManifestFile(dir, entry, files);
}

async function writeManifestFile(dir: string, entry: CheckpointEntry, files: CheckpointManifest['files']): Promise<void> {
	const manifest: CheckpointManifest = { root: entry.root, requestId: entry.requestId, files, runs: entry.runs, createdAt: entry.createdAt };
	await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
}

async function writeIndex(id: string, requestId: string | undefined): Promise<void> {
	await mkdir(storeRoot, { recursive: true });
	const indexPath = path.join(storeRoot, 'index.json');
	let byRequestOnDisk: Record<string, string> = {};
	try {
		const parsed: unknown = JSON.parse(await readFile(indexPath, 'utf8'));
		if (parsed && typeof parsed === 'object') {
			const record = Object.fromEntries(Object.entries(parsed));
			const stored = record.byRequest;
			if (stored && typeof stored === 'object') {
				for (const [key, value] of Object.entries(stored)) {
					if (typeof value === 'string') {
						byRequestOnDisk[key] = value;
					}
				}
			}
		}
	} catch {
		byRequestOnDisk = {};
	}
	if (requestId) {
		byRequestOnDisk[requestId] = id;
	}
	await writeFile(indexPath, JSON.stringify({ latest: id, byRequest: byRequestOnDisk }), 'utf8');
}

async function readCheckpoint(idOrRequest: string): Promise<CheckpointEntry | undefined> {
	const id = await resolveStoredId(idOrRequest);
	if (!id) {
		return undefined;
	}
	let raw: string;
	try {
		raw = await readFile(path.join(storeRoot, id, 'manifest.json'), 'utf8');
	} catch {
		return undefined;
	}
	let manifest: CheckpointManifest | undefined;
	try {
		manifest = parseManifest(JSON.parse(raw));
	} catch {
		return undefined;
	}
	if (!manifest) {
		return undefined;
	}
	const files = new Map<string, string | null>();
	for (const file of manifest.files) {
		if (file.missing) {
			files.set(file.path, null);
			continue;
		}
		if (!file.blob) {
			continue;
		}
		try {
			files.set(file.path, await readFile(path.join(storeRoot, id, file.blob), 'utf8'));
		} catch {
			// A missing blob must not delete the workspace file.
		}
	}
	const entry: CheckpointEntry = { root: manifest.root, requestId: manifest.requestId, files, runs: manifest.runs ?? [], createdAt: manifest.createdAt ?? Number.MAX_SAFE_INTEGER };
	ledger.set(id, entry);
	if (manifest.requestId) {
		byRequest.set(manifest.requestId, id);
	}
	return entry;
}

async function readLatestId(): Promise<string | undefined> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path.join(storeRoot, 'index.json'), 'utf8'));
		if (!parsed || typeof parsed !== 'object') {
			return undefined;
		}
		const latest = Object.fromEntries(Object.entries(parsed)).latest;
		return typeof latest === 'string' ? latest : undefined;
	} catch {
		return undefined;
	}
}

async function resolveStoredId(idOrRequest: string): Promise<string | undefined> {
	if (idOrRequest.startsWith('teenva-')) {
		return idOrRequest;
	}
	try {
		const parsed: unknown = JSON.parse(await readFile(path.join(storeRoot, 'index.json'), 'utf8'));
		if (!parsed || typeof parsed !== 'object') {
			return undefined;
		}
		const record = Object.fromEntries(Object.entries(parsed));
		const stored = record.byRequest;
		if (!stored || typeof stored !== 'object') {
			return undefined;
		}
		const id = Object.fromEntries(Object.entries(stored))[idOrRequest];
		return typeof id === 'string' ? id : undefined;
	} catch {
		return undefined;
	}
}

function parseManifest(value: unknown): CheckpointManifest | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = Object.fromEntries(Object.entries(value));
	if (typeof record.root !== 'string' || !Array.isArray(record.files)) {
		return undefined;
	}
	const files: CheckpointManifest['files'] = [];
	for (const item of record.files) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const file = Object.fromEntries(Object.entries(item));
		if (typeof file.path !== 'string') {
			continue;
		}
		files.push({
			path: file.path,
			missing: file.missing === true,
			blob: typeof file.blob === 'string' ? file.blob : undefined,
		});
	}
	const runs: TerminalRun[] = [];
	if (Array.isArray(record.runs)) {
		for (const item of record.runs) {
			if (item && typeof item === 'object') {
				const run = Object.fromEntries(Object.entries(item));
				if (typeof run.command === 'string') {
					runs.push({ command: run.command, cwd: typeof run.cwd === 'string' ? run.cwd : undefined });
				}
			}
		}
	}
	return {
		root: record.root,
		requestId: typeof record.requestId === 'string' ? record.requestId : undefined,
		files,
		runs,
		createdAt: typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : undefined,
	};
}
