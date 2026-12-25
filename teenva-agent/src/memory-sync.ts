/**
 * Cache sync for `.teenva/memories.md` (Phase G).
 *
 * The server copy is the source of truth. `syncMemories` pulls the server copy first, merges local-only
 * lines into it, writes the local cache when it changed, and pushes with optimistic concurrency
 * (`base_etag`, retried on 409). On conflict the server copy wins, then local-only facts are merged back.
 *
 * Sync is on by default for a signed-in client. Set `TEENVA_MEMORY_SYNC=0` to keep the local file only.
 * Offline failures leave the local file unchanged.
 *
 *   const client = createHttpMemoryClient({ baseUrl: 'https://host/api/v1', apiKey, fetchImpl: fetch });
 *   await syncMemories(host, client, repoId);
 *
 * Server contract: `GET/PUT/DELETE {baseUrl}/coder-memories`, see `tnv/routers/coder_memories.py`.
 */
import { createHash } from 'node:crypto';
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
	status: 'disabled' | 'unchanged' | 'synced' | 'conflict' | 'offline';
	pulled: boolean;
	pushed: boolean;
	lines: number;
}

export const SYNC_MAX_ATTEMPTS = 3;

export function memorySyncEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(?:0|off|false|no)$/i.test((env.TEENVA_MEMORY_SYNC ?? '').trim());
}

/** Same repo id the code index uses: a short hash of the workspace folder name. */
export function repoIdForWorkspace(root: string): string {
	const name = path.basename(root).toLowerCase() || 'workspace';
	return createHash('sha256').update(name).digest('hex').slice(0, 24);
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

/** Drop task-list lines so a cache push stays one durable fact per line. */
function durableFacts(text: string): string {
	const lines = text.replace(/\r/g, '').split('\n').filter((line) => {
		const trimmed = line.trim();
		if (!trimmed) {
			return false;
		}
		return !/^\s*(?:[-*]\s+\[[ xX]\]|TODO\b|\d+\.\s)/.test(line);
	});
	return lines.length > 0 ? `${lines.join('\n')}\n` : '';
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
	let remote: RemoteMemories;
	try {
		remote = await client.get(repoId);
	} catch {
		const lines = local.trim() ? local.trim().split('\n').length : 0;
		return { status: 'offline', pulled: false, pushed: false, lines };
	}
	// Server copy first, then local-only facts. The server wins on a conflicting rewrite.
	let merged = durableFacts(capLines(mergeMemories(remote.content, local)));
	let pushed = false;
	let conflict = false;
	for (let attempt = 0; attempt < SYNC_MAX_ATTEMPTS; attempt++) {
		if (merged.trim() === remote.content.trim()) {
			break;
		}
		let result: RemotePutResult;
		try {
			result = await client.put(repoId, merged, remote.etag);
		} catch {
			const pulled = merged.trim() !== local.trim();
			if (pulled) {
				await host.writeFile(path.resolve(host.workspaceRoot, MEMORY_PATH), merged);
			}
			const lines = merged.trim() ? merged.trim().split('\n').length : 0;
			return { status: 'offline', pulled, pushed: false, lines };
		}
		if (result.ok) {
			pushed = true;
			conflict = false;
			remote = { content: result.content, etag: result.etag };
			merged = capLines(result.content || merged);
			break;
		}
		conflict = true;
		remote = { content: result.content, etag: result.etag };
		merged = durableFacts(capLines(mergeMemories(remote.content, merged)));
	}
	const pulled = merged.trim() !== local.trim();
	if (pulled) {
		await host.writeFile(path.resolve(host.workspaceRoot, MEMORY_PATH), merged);
	}
	const lines = merged.trim() ? merged.trim().split('\n').length : 0;
	const status = conflict && !pushed ? 'conflict' : pushed || pulled ? 'synced' : 'unchanged';
	return { status, pulled, pushed, lines };
}

export async function syncMemoriesFromRemote(
	host: TeenvaHost,
	remote: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch } | undefined,
	repoId: string,
): Promise<SyncResult> {
	if (!remote?.apiKey || !memorySyncEnabled()) {
		const local = (await readMemoryFile(host)) ?? '';
		return { status: remote?.apiKey ? 'disabled' : 'offline', pulled: false, pushed: false, lines: local.trim() ? local.trim().split('\n').length : 0 };
	}
	const fetchImpl = remote.fetchImpl ?? fetch;
	const client = createHttpMemoryClient({
		baseUrl: remote.baseUrl,
		apiKey: remote.apiKey,
		fetchImpl: (url, init) => fetchImpl(url, init as RequestInit),
	});
	return syncMemories(host, client, repoId);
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
