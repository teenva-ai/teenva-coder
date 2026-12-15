/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import { remoteJson, type RemoteClient } from '../../../../../teenva-agent/src/remote.ts';
import type { CodeIndexHit, CodeIndexUpsertResult } from '../../../../../teenva-agent/src/index.ts';

const DEFAULT_CHAT_COMPLETIONS_URL = 'https://ai-api.teenvaai.in/api/v1/chat/completions';
const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';
const BATCH = 40;
const FLUSH_MS = 2_500;

const pending = new Map<string, CodeIndexUpsertResult>();
let rootForPending: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let flushing = false;

/** Queue changed local index rows for idle backend upsert. Never blocks the agent loop. */
export function queueCodeIndexSync(root: string, results: readonly CodeIndexUpsertResult[]): void {
	if (results.length === 0) {
		return;
	}
	if (rootForPending && rootForPending !== root) {
		pending.clear();
	}
	rootForPending = root;
	for (const result of results) {
		if (!result.changed) {
			continue;
		}
		pending.set(result.path, result);
	}
	if (timer) {
		clearTimeout(timer);
	}
	timer = setTimeout(() => {
		timer = undefined;
		void flushCodeIndexSync();
	}, FLUSH_MS);
}

export async function flushCodeIndexSync(): Promise<void> {
	if (flushing || pending.size === 0 || !rootForPending) {
		return;
	}
	flushing = true;
	const root = rootForPending;
	const batch = [...pending.values()].slice(0, BATCH);
	for (const item of batch) {
		pending.delete(item.path);
	}
	try {
		const remote = await resolveRemote();
		if (!remote) {
			return;
		}
		const repoId = repoIdFor(root);
		await remoteJson(remote, '/agent-tools/code-index/upsert', {
			repo_id: repoId,
			repo_name: path.basename(root),
			schema_version: '3',
			files: batch.map(item => ({
				path: item.path,
				content_hash: item.contentHash,
				symbols: item.symbols,
				chunks: item.chunks.map(chunk => {
					const neural = (item.neuralVectors ?? []).find(
						entry => entry.symbol === chunk.symbol && entry.startLine === chunk.startLine,
					);
					return {
						symbol: chunk.symbol,
						start_line: chunk.startLine,
						text: chunk.text,
						hash_vec: chunk.vector,
						neural_vec: neural?.vector,
					};
				}),
				imports: (item.imports ?? []).map(entry => ({
					imported: entry.imported,
					resolved: entry.resolved,
					kind: entry.kind,
					start_line: entry.startLine,
				})),
				refs: (item.refs ?? []).map(entry => ({
					name: entry.name,
					kind: entry.kind,
					start_line: entry.startLine,
				})),
			})),
		});
	} catch {
		// Idle sync must not surface errors into chat.
		for (const item of batch) {
			pending.set(item.path, item);
		}
	} finally {
		flushing = false;
		if (pending.size > 0) {
			queueCodeIndexSync(root, [...pending.values()]);
		}
	}
}

/** Optional CrossEncoder / lexical rerank via teenva-web. Opt-in: TEENVA_CODER_REMOTE_RERANK=1. */
export async function rerankCodeIndexRemote(
	root: string,
	query: string,
	hits: readonly CodeIndexHit[],
	limit = 12,
): Promise<CodeIndexHit[] | undefined> {
	if (!remoteRerankEnabled() || hits.length === 0) {
		return undefined;
	}
	try {
		const remote = await resolveRemote();
		if (!remote) {
			return undefined;
		}
		const response = await remoteJson(remote, '/agent-tools/code-index/rerank', {
			query,
			limit,
			hits: hits.map(hit => ({
				path: hit.path,
				symbol: hit.symbol,
				start_line: hit.startLine,
				text: hit.text,
				lane: hit.lane,
				score: hit.score,
			})),
		});
		if (response.status < 200 || response.status >= 300) {
			return undefined;
		}
		const parsed = JSON.parse(response.text) as {
			hits?: Array<{ path: string; symbol: string; start_line: number; text?: string; lane?: string; score?: number }>;
		};
		if (!parsed.hits || parsed.hits.length === 0) {
			return undefined;
		}
		return parsed.hits.map(hit => ({
			path: hit.path,
			symbol: hit.symbol,
			startLine: hit.start_line,
			text: hit.text ?? '',
			lane: (hit.lane as CodeIndexHit['lane']) || 'fts',
			score: hit.score ?? 0,
		}));
	} catch {
		return undefined;
	}
}

function remoteRerankEnabled(): boolean {
	return process.env.TEENVA_CODER_REMOTE_RERANK === '1'
		|| process.env.TEENVA_CODER_REMOTE_RERANK?.toLowerCase() === 'true';
}

/** Query the backend mirror when the local index is empty. */
export async function queryCodeIndexRemote(root: string, query: string): Promise<string | undefined> {
	try {
		const remote = await resolveRemote();
		if (!remote) {
			return undefined;
		}
		const response = await remoteJson(remote, '/agent-tools/code-index/query', {
			repo_id: repoIdFor(root),
			query,
			limit: 12,
		});
		if (response.status < 200 || response.status >= 300) {
			return undefined;
		}
		const parsed = JSON.parse(response.text) as {
			note?: string;
			hits?: Array<{ path: string; symbol: string; start_line: number; lane: string }>;
		};
		if (!parsed.hits || parsed.hits.length === 0) {
			return undefined;
		}
		const hits: CodeIndexHit[] = parsed.hits.map(hit => ({
			path: hit.path,
			symbol: hit.symbol,
			startLine: hit.start_line,
			text: '',
			lane: (hit.lane as CodeIndexHit['lane']) || 'fts',
			score: 0,
		}));
		const note = parsed.note ?? 'Search: remote.';
		return `${note}\n${hits.map(hit => `${hit.path}:${hit.startLine}: [${hit.lane}] ${hit.symbol}`).join('\n')}`;
	} catch {
		return undefined;
	}
}

export function repoIdFor(root: string): string {
	const name = path.basename(root).toLowerCase() || 'workspace';
	return createHash('sha256').update(name).digest('hex').slice(0, 24);
}

async function resolveRemote(): Promise<RemoteClient | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND);
	} catch {
		value = undefined;
	}
	const record = value && typeof value === 'object' ? value as { url?: unknown; apiKey?: unknown } : undefined;
	const url = typeof record?.url === 'string' && record.url ? record.url : DEFAULT_CHAT_COMPLETIONS_URL;
	const apiKey = typeof record?.apiKey === 'string' && record.apiKey ? record.apiKey : undefined;
	if (!apiKey) {
		return undefined;
	}
	return {
		baseUrl: url.replace(/\/chat\/completions\/?$/, ''),
		apiKey,
	};
}
