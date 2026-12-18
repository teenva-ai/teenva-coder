/**
 * Optional mirror of `.teenva/memories.md` to the server, per user and repo (checklist 6.10.B2).
 *
 * The file stays the source of truth on a machine. `syncMemories` pulls the server copy, merges it with the
 * local file (a line-set union, so two machines that each added a fact keep both), writes the file when it
 * changed, and pushes the merge back with optimistic concurrency (`base_etag`, retried on 409).
 *
 * Opt-in: nothing runs unless `TEENVA_MEMORY_SYNC=1` (editor wiring can pass `enabled: true` from a setting
 * later). The network is injected as a {@link MemorySyncClient}, so tests use a fake. Usage from the editor:
 *
 *   const client = createHttpMemoryClient({ baseUrl: 'https://host/api/v1', apiKey, fetchImpl: fetch });
 *   await syncMemories(host, client, repoId); // repoId: hash of the normalised git remote url, or the folder name
 *
 * Server contract: `GET/PUT/DELETE {baseUrl}/coder-memories`, see `tnv/routers/coder_memories.py`.
 */
import path from 'node:path';
import { MEMORY_LINE_CAP, MEMORY_PATH, readMemoryFile } from './memories.ts';
import type { TeenvaHost } from './types.ts';

export interface RemoteMemories {
	content: string;
	etag: string;
}

export type RemotePutResult = ({ ok: true } & RemoteMemories) | ({ ok: false; conflict: true } & RemoteMemories);

export interface MemorySyncClient {
	get(repoId: string): Promise<RemoteMemories>;
	put(repoId: string, content: string, baseEtag: string): Promise<RemotePutResult>;
}

export interface SyncResult {
	status: 'disabled' | 'unchanged' | 'synced' | 'conflict';
	pulled: boolean;
	pushed: boolean;
	lines: number;
}

export const SYNC_MAX_ATTEMPTS = 3;

export function memorySyncEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return /^(?:1|on|true|yes)$/i.test((env.TEENVA_MEMORY_SYNC ?? '').trim());
}

function normalise(line: string): string {
	return line.replace(/^\s*(?:[-*]\s+)?/, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Union of two memory files. Local order is kept; a line only the remote has is inserted after the remote line
 * that preceded it (so a new bullet lands under its section), else appended. Lines are deduplicated by their
 * normalised text (case, bullet marker and spacing ignored). Blank lines of the remote are dropped.
 * Pure. Merging a text with itself, or with an empty text, returns that text.
 */
export function mergeMemories(local: string, remote: string): string {
	const result = local.replace(/\r/g, '').split('\n');
	while (result.length > 0 && result[result.length - 1].trim() === '') {
		result.pop();
	}
	const seen = new Set<string>();
	for (const line of result) {
		const key = normalise(line);
		if (key) {
			seen.add(key);
		}
	}
	let anchor = result.length - 1;
	for (const line of remote.replace(/\r/g, '').split('\n')) {
		const key = normalise(line);
		if (!key) {
			continue;
		}
		if (seen.has(key)) {
			const found = result.findIndex((existing) => normalise(existing) === key);
			if (found >= 0) {
				anchor = found;
			}
			continue;
		}
		seen.add(key);
		anchor += 1;
		result.splice(anchor, 0, line.replace(/\s+$/, ''));
	}
	return result.length > 0 ? `${result.join('\n')}\n` : '';
}

/** Keep the newest lines when a merge goes over the file cap. */
function capLines(text: string): string {
	const lines = text.replace(/\n$/, '').split('\n');
	return lines.length > MEMORY_LINE_CAP ? `${lines.slice(lines.length - MEMORY_LINE_CAP).join('\n')}\n` : text;
}

export async function syncMemories(
	host: TeenvaHost,
	client: MemorySyncClient,
	repoId: string,
	options: { enabled?: boolean } = {},
): Promise<SyncResult> {
	if (!(options.enabled ?? memorySyncEnabled())) {
		return { status: 'disabled', pulled: false, pushed: false, lines: 0 };
	}
	const local = (await readMemoryFile(host)) ?? '';
	let remote = await client.get(repoId);
	let merged = capLines(mergeMemories(local, remote.content));
	let pushed = false;
	let conflict = false;
	for (let attempt = 0; attempt < SYNC_MAX_ATTEMPTS; attempt++) {
		if (merged.trim() === remote.content.trim()) {
			break;
		}
		const result = await client.put(repoId, merged, remote.etag);
		if (result.ok) {
			pushed = true;
			conflict = false;
			break;
		}
		conflict = true;
		remote = { content: result.content, etag: result.etag };
		merged = capLines(mergeMemories(merged, remote.content));
	}
	const pulled = merged.trim() !== local.trim();
	if (pulled) {
		await host.writeFile(path.resolve(host.workspaceRoot, MEMORY_PATH), merged);
	}
	const lines = merged.trim() ? merged.trim().split('\n').length : 0;
	const status = conflict ? 'conflict' : pushed || pulled ? 'synced' : 'unchanged';
	return { status, pulled, pushed, lines };
}

export interface HttpMemoryClientOptions {
	/** Up to and including `/api/v1`. */
	baseUrl: string;
	apiKey: string;
	fetchImpl: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;
}

/** Client for the server mirror. The caller supplies the key and the fetch; nothing is stored here. */
export function createHttpMemoryClient(options: HttpMemoryClientOptions): MemorySyncClient {
	const url = `${options.baseUrl.replace(/\/+$/, '')}/coder-memories`;
	const headers = { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' };
	return {
		async get(repoId) {
			const response = await options.fetchImpl(`${url}?repo=${encodeURIComponent(repoId)}`, { headers });
			if (!response.ok) {
				throw new Error(`memory sync: GET failed with status ${response.status}`);
			}
			const body = (await response.json()) as RemoteMemories;
			return { content: body.content ?? '', etag: body.etag ?? '' };
		},
		async put(repoId, content, baseEtag) {
			const response = await options.fetchImpl(url, { method: 'PUT', headers, body: JSON.stringify({ repo: repoId, content, base_etag: baseEtag }) });
			if (response.status === 409) {
				const body = (await response.json()) as RemoteMemories;
				return { ok: false, conflict: true, content: body.content ?? '', etag: body.etag ?? '' };
			}
			if (!response.ok) {
				throw new Error(`memory sync: PUT failed with status ${response.status}`);
			}
			const body = (await response.json()) as RemoteMemories;
			return { ok: true, content: body.content ?? '', etag: body.etag ?? '' };
		},
	};
}
