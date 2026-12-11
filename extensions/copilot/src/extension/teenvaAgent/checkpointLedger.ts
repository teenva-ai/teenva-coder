/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { filesToRestore, type CheckpointFile } from '../../../../../teenva-agent/src/index.ts';

interface CheckpointEntry {
	root: string;
	requestId?: string;
	files: Map<string, string | null>;
}

interface CheckpointManifest {
	root: string;
	requestId?: string;
	files: Array<{ path: string; missing: boolean; blob?: string }>;
}

const ledger = new Map<string, CheckpointEntry>();
const byRequest = new Map<string, string>();
let latestCheckpointId: string | undefined;
let persistChain: Promise<void> = Promise.resolve();

const storeRoot = path.join(homedir(), '.teenvacoder', 'checkpoints');

export function beginCheckpoint(root: string, requestId: string | undefined): { id: string; files: Map<string, string | null> } {
	const id = `teenva-${Date.now().toString(36)}-${ledger.size + 1}`;
	const files = new Map<string, string | null>();
	ledger.set(id, { root, requestId, files });
	if (requestId) {
		byRequest.set(requestId, id);
	}
	latestCheckpointId = id;
	return { id, files };
}

export function checkpointFileCount(id: string): number {
	return ledger.get(id)?.files.size ?? 0;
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

/** Writes the checkpoint's files back. Returns how many files were restored, or undefined when the id is unknown. */
export async function restoreCheckpoint(idOrRequest: string | undefined): Promise<number | undefined> {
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
	return files.length;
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
	const manifest: CheckpointManifest = { root: entry.root, requestId: entry.requestId, files };
	await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
	await writeIndex(id, entry.requestId);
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
	const entry: CheckpointEntry = { root: manifest.root, requestId: manifest.requestId, files };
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
	return {
		root: record.root,
		requestId: typeof record.requestId === 'string' ? record.requestId : undefined,
		files,
	};
}
