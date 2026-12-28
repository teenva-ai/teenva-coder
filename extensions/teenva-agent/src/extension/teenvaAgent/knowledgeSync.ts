/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { KnowledgeBackendClient } from '../../../../../teenva-agent/src/knowledge/api.ts';
import { isFullPack, recomputePackHash, toEditorLayout } from '../../../../../teenva-agent/src/knowledge/editor-layout.ts';
import { KnowledgeEngine } from '../../../../../teenva-agent/src/knowledge/engine.ts';
import { loadPack, type KnowledgePack } from '../../../../../teenva-agent/src/knowledge/pack.ts';
import type { KnowledgeServiceImpl } from '../../../../../teenva-agent/src/knowledge/service.ts';

/**
 * Keeps the knowledge pack in step with the server, without ever making things worse.
 *
 * - The pack that ships with the editor is the floor: it is always loaded first and used whenever anything below fails.
 * - At most every 6 hours (and only when the user is signed in and the server advertises `knowledge`) the manifest is
 *   compared with the active pack. A different `pack_hash` triggers one download, sent with `If-None-Match` so an
 *   unchanged pack costs a 304.
 * - A download is accepted only when it is complete and well formed: size bound, `pack_hash` recomputed from the raw
 *   text equals the declared one (and the ETag), the format is supported, the pack loads and answers a test query,
 *   and its version is not older than the active one.
 * - The accepted pack is saved with one atomic rename (`knowledge-server-pack.json`) and hot swapped into the service.
 *   The next start loads it from disk. A rejected or failed download changes nothing and is reported through
 *   `status().problems`.
 */

export const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const MAX_PACK_BYTES = 8 * 1024 * 1024;
const STORED_FILE = 'knowledge-server-pack.json';
const STATE_FILE = 'knowledge-sync.json';
const FIRST_CHECK_DELAY_MS = 20_000;
const TICK_MS = 60 * 60 * 1000;

export type SyncOutcome = 'disabled' | 'skipped-recent' | 'offline' | 'current' | 'updated' | 'rejected' | 'older';

export interface KnowledgeSyncOptions {
	service: KnowledgeServiceImpl;
	/** The current backend client (it can change when the user signs in or out). */
	client: () => KnowledgeBackendClient | undefined;
	/** Folder that belongs to the extension (global storage). Created when needed. */
	dir: string;
	now?: () => number;
	intervalMs?: number;
}

interface StoredPack {
	v: 1;
	pack_hash: string;
	pack_version: string;
	saved_at: number;
	core: unknown;
	detail: unknown;
}

interface SyncState {
	lastCheck?: number;
}

/** `1.10.0` vs `1.9.3`: numeric parts compared in order; non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
	const pa = a.split(/[.+-]/).map(x => Number.parseInt(x, 10) || 0);
	const pb = b.split(/[.+-]/).map(x => Number.parseInt(x, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d !== 0) {
			return d < 0 ? -1 : 1;
		}
	}
	return 0;
}

export type Validated =
	| { ok: true; pack: KnowledgePack; core: unknown; detail: unknown; packHash: string; packVersion: string }
	| { ok: false; reason: string };

/** Everything that must hold before a downloaded pack may replace the active one. Never throws. */
export function validateDownloadedPack(body: string, expected: { etag?: string; manifestHash?: string } = {}): Validated {
	try {
		if (typeof body !== 'string' || body.length === 0) {
			return { ok: false, reason: 'empty download' };
		}
		if (body.length > MAX_PACK_BYTES) {
			return { ok: false, reason: `download is larger than ${MAX_PACK_BYTES / 1024 / 1024} MB` };
		}
		const hash = recomputePackHash(body);
		if (!hash) {
			return { ok: false, reason: 'download has no pack_hash member' };
		}
		if (hash.computed !== hash.declared) {
			return { ok: false, reason: 'pack_hash does not match the content (incomplete or altered download)' };
		}
		if (expected.etag && expected.etag !== hash.declared) {
			return { ok: false, reason: 'pack_hash does not match the ETag of the response' };
		}
		if (expected.manifestHash && expected.manifestHash !== hash.declared) {
			return { ok: false, reason: 'the server pack changed during the download' };
		}
		const parsed = JSON.parse(body) as Record<string, unknown>;
		if (!isFullPack(parsed)) {
			return { ok: false, reason: 'download is not a knowledge pack' };
		}
		const { core, detail } = toEditorLayout(parsed as never);
		const loaded = loadPack(core);
		if (!loaded.pack) {
			return { ok: false, reason: loaded.problems[0] ?? 'pack could not be loaded' };
		}
		if (loaded.pack.n < 1) {
			return { ok: false, reason: 'pack has no rules' };
		}
		// the pack must answer: a query and a digest run without error and the digest is not empty
		const engine = new KnowledgeEngine(loaded.pack);
		const probe = engine.query('sql injection', { mode: 'pull' });
		const digest = engine.digest({ languages: ['python'], frameworks: [], domains: [] }, 250);
		if (!probe.hits.length || !digest.ruleIds.length) {
			return { ok: false, reason: 'pack does not answer the self test' };
		}
		loaded.pack.setDetail(detail);
		return { ok: true, pack: loaded.pack, core, detail, packHash: hash.declared, packVersion: loaded.pack.packVersion };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

export class KnowledgeSync {
	private readonly service: KnowledgeServiceImpl;
	private readonly clientOf: () => KnowledgeBackendClient | undefined;
	private readonly dir: string;
	private readonly now: () => number;
	private readonly intervalMs: number;
	private first: ReturnType<typeof setTimeout> | undefined;
	private tickTimer: ReturnType<typeof setInterval> | undefined;
	private running: Promise<SyncOutcome> | undefined;
	private disposed = false;

	constructor(options: KnowledgeSyncOptions) {
		this.service = options.service;
		this.clientOf = options.client;
		this.dir = options.dir;
		this.now = options.now ?? Date.now;
		this.intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
	}

	/** Load the pack saved by an earlier session, if it is valid and not older than the bundled one. Never throws. */
	async loadStored(): Promise<'none' | 'loaded' | 'rejected'> {
		try {
			let text: string;
			try {
				text = await fsp.readFile(path.join(this.dir, STORED_FILE), 'utf8');
			} catch {
				return 'none';
			}
			const stored = JSON.parse(text) as Partial<StoredPack>;
			if (stored.v !== 1 || typeof stored.pack_hash !== 'string' || !stored.core) {
				return 'rejected';
			}
			const loaded = loadPack(stored.core);
			if (!loaded.pack || loaded.pack.packHash !== stored.pack_hash) {
				return 'rejected';
			}
			if (compareVersions(loaded.pack.packVersion, this.service.status().packVersion) < 0) {
				return 'rejected';
			}
			loaded.pack.setDetail(stored.detail);
			this.service.swapPack(loaded.pack, 'server');
			return 'loaded';
		} catch {
			return 'rejected';
		}
	}

	private async readState(): Promise<SyncState> {
		try {
			return JSON.parse(await fsp.readFile(path.join(this.dir, STATE_FILE), 'utf8')) as SyncState;
		} catch {
			return {};
		}
	}

	private async writeState(state: SyncState): Promise<void> {
		try {
			await fsp.mkdir(this.dir, { recursive: true });
			await fsp.writeFile(path.join(this.dir, STATE_FILE), JSON.stringify(state));
		} catch {
			// not being able to remember the time only means one more check
		}
	}

	/** One check. Concurrent calls share the running one. Never throws. */
	checkNow(options: { force?: boolean } = {}): Promise<SyncOutcome> {
		this.running ??= this.check(options.force === true).catch(() => 'offline' as const).finally(() => { this.running = undefined; });
		return this.running;
	}

	private async check(force: boolean): Promise<SyncOutcome> {
		const client = this.clientOf();
		if (!client) {
			return 'disabled';
		}
		const state = await this.readState();
		if (!force && state.lastCheck !== undefined && this.now() - state.lastCheck < this.intervalMs && this.now() >= state.lastCheck) {
			return 'skipped-recent';
		}
		await client.refresh?.();
		if (!client.available()) {
			return 'offline';
		}
		const manifest = await client.manifest();
		if (!manifest) {
			return 'offline';
		}
		const current = this.service.status();
		if (manifest.packHash === current.packHash) {
			this.service.setSyncProblem(undefined);
			await this.writeState({ lastCheck: this.now() });
			return 'current';
		}
		const answer = await client.pack(current.packHash);
		if (answer === undefined) {
			return 'offline';
		}
		if (answer === 'not-modified') {
			await this.writeState({ lastCheck: this.now() });
			return 'current';
		}
		const checked = validateDownloadedPack(answer.body, { etag: answer.etag || undefined, manifestHash: manifest.packHash });
		if (!checked.ok) {
			this.service.setSyncProblem(`server pack rejected: ${checked.reason}`);
			return 'rejected';
		}
		if (compareVersions(checked.packVersion, current.packVersion) < 0) {
			this.service.setSyncProblem(undefined);
			await this.writeState({ lastCheck: this.now() });
			return 'older';
		}
		let saved = true;
		try {
			await this.save(checked);
		} catch (error) {
			saved = false;
			this.service.setSyncProblem(`server pack is active but could not be saved: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.service.swapPack(checked.pack, 'server');
		if (saved) {
			this.service.setSyncProblem(undefined);
		}
		await this.writeState({ lastCheck: this.now() });
		return 'updated';
	}

	/** Write to a temporary file, then rename over the old one: a reader sees the old pack or the new one, never half of it. */
	private async save(checked: Extract<Validated, { ok: true }>): Promise<void> {
		await fsp.mkdir(this.dir, { recursive: true });
		const record: StoredPack = { v: 1, pack_hash: checked.packHash, pack_version: checked.packVersion, saved_at: this.now(), core: checked.core, detail: checked.detail };
		const target = path.join(this.dir, STORED_FILE);
		const temp = `${target}.${process.pid}.tmp`;
		try {
			await fsp.writeFile(temp, JSON.stringify(record));
			await fsp.rename(temp, target);
		} catch (error) {
			await fsp.rm(temp, { force: true }).catch(() => undefined);
			throw error;
		}
	}

	/** First check shortly after start, then hourly ticks; `checkNow` itself limits real work to every 6 hours. */
	start(): void {
		if (this.disposed || this.first || this.tickTimer) {
			return;
		}
		this.first = setTimeout(() => { void this.checkNow(); }, FIRST_CHECK_DELAY_MS);
		this.tickTimer = setInterval(() => { void this.checkNow(); }, TICK_MS);
	}

	dispose(): void {
		this.disposed = true;
		if (this.first) {
			clearTimeout(this.first);
		}
		if (this.tickTimer) {
			clearInterval(this.tickTimer);
		}
		this.first = undefined;
		this.tickTimer = undefined;
	}
}
