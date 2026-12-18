/**
 * Pre-retrieval for the live harness (3.15.F4).
 *
 * Controlled by TEENVA_HARNESS_RETRIEVAL=off|local|backend (default off).
 * Builds a CodeIndexStore from task.files, packs hits, and returns a labelled
 * block to prepend to the first user message — same shape as editor pre-retrieval.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packContext, estimateTokens } from '../code-index/context-pack.ts';
import { createEmbedder } from '../code-index/embeddings.ts';
import { CodeIndexStore, type CodeIndexHit } from '../code-index/store.ts';

export type HarnessRetrievalMode = 'off' | 'local' | 'backend';

const PRE_RETRIEVAL_HEADER = 'Relevant code (retrieved from the index)';
const PRE_RETRIEVAL_HITS = 16;
const DEFAULT_BUDGET = 4000;
const MAX_QUERY_CHARS = 1200;

export function harnessRetrievalMode(env: NodeJS.ProcessEnv = process.env): HarnessRetrievalMode {
	const raw = (env.TEENVA_HARNESS_RETRIEVAL || 'off').trim().toLowerCase();
	if (raw === 'local' || raw === 'backend' || raw === 'on') {
		return raw === 'on' ? 'local' : raw;
	}
	return 'off';
}

function retrievalQuery(instruction: string): string {
	const text = instruction.replace(/\s+/g, ' ').trim();
	return text.length > MAX_QUERY_CHARS ? text.slice(0, MAX_QUERY_CHARS) : text;
}

function labelBlock(packed: string): string {
	const body = packed.trim();
	if (!body) {
		return '';
	}
	return `# ${PRE_RETRIEVAL_HEADER}\n\nFound automatically for the user's latest request, before any tool call. Ranked best first; it can be incomplete or out of date, so read a file before you edit it.\n\n${body}`;
}

function labelTokens(): number {
	return estimateTokens(labelBlock('x')) + 4;
}

export interface HarnessRetrievalResult {
	text: string;
	mode: HarnessRetrievalMode;
	hitCount: number;
	tokens: number;
}

/**
 * Index `files` under a temp workspace (or `workspaceRoot` if provided and already
 * materialized), query with the prompt, pack into a budgeted labelled block.
 */
export async function buildHarnessRetrievalBlock(opts: {
	prompt: string;
	files: Record<string, string>;
	workspaceRoot?: string;
	mode?: HarnessRetrievalMode;
	tokenBudget?: number;
	env?: NodeJS.ProcessEnv;
}): Promise<HarnessRetrievalResult> {
	const env = opts.env ?? process.env;
	const mode = opts.mode ?? harnessRetrievalMode(env);
	if (mode === 'off' || !opts.prompt.trim() || Object.keys(opts.files).length === 0) {
		return { text: '', mode, hitCount: 0, tokens: 0 };
	}

	let root = opts.workspaceRoot;
	let temporary = false;
	if (!root) {
		root = await mkdtemp(path.join(tmpdir(), 'teenva-harness-idx-'));
		temporary = true;
		for (const [rel, content] of Object.entries(opts.files)) {
			const target = path.resolve(root, rel);
			if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
				continue;
			}
			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(target, content, 'utf8');
		}
	}

	let store: CodeIndexStore | undefined;
	try {
		// Lexical-only by default so the harness does not block on Ollama. Set
		// TEENVA_HARNESS_RETRIEVAL_NEURAL=1 to include the neural lane.
		const neuralOn = (env.TEENVA_HARNESS_RETRIEVAL_NEURAL || '').trim() === '1';
		store = CodeIndexStore.openWorkspace(root, createEmbedder({ enabled: neuralOn }));
		for (const [rel, content] of Object.entries(opts.files)) {
			await store.upsertFileAsync(rel.replace(/\\/g, '/'), content);
		}
		if (store.fileCount() === 0) {
			return { text: '', mode, hitCount: 0, tokens: 0 };
		}

		const query = retrievalQuery(opts.prompt);
		const budget = Math.max(400, opts.tokenBudget ?? DEFAULT_BUDGET);
		const result = await store.queryAsync(query, PRE_RETRIEVAL_HITS);
		let hits: readonly CodeIndexHit[] = result.hits;

		if (mode === 'backend') {
			const remote = await tryBackendQuery(query, PRE_RETRIEVAL_HITS, env);
			if (remote.length > 0) {
				hits = mergeHits(hits, remote, PRE_RETRIEVAL_HITS);
			}
		}

		if (hits.length === 0) {
			return { text: '', mode, hitCount: 0, tokens: 0 };
		}

		const byPath = new Map(Object.entries(opts.files).map(([p, c]) => [p.replace(/\\/g, '/'), c]));
		const packed = packContext(hits, {
			tokenBudget: Math.max(0, budget - labelTokens()),
			readSpan: (filePath, start, end) => {
				const content = byPath.get(filePath.replace(/\\/g, '/'));
				if (!content) {
					return undefined;
				}
				const lines = content.split('\n');
				return lines.slice(Math.max(0, start - 1), end).join('\n');
			},
		});
		const text = labelBlock(packed.text);
		return { text, mode, hitCount: hits.length, tokens: packed.tokens };
	} catch {
		return { text: '', mode, hitCount: 0, tokens: 0 };
	} finally {
		store?.close();
		if (temporary && root) {
			await rm(root, { recursive: true, force: true }).catch(() => undefined);
		}
	}
}

function mergeHits(local: readonly CodeIndexHit[], remote: readonly CodeIndexHit[], limit: number): CodeIndexHit[] {
	const seen = new Set<string>();
	const out: CodeIndexHit[] = [];
	for (const hit of [...local, ...remote]) {
		const key = `${hit.path}:${hit.startLine}:${hit.symbol}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push(hit);
		if (out.length >= limit) {
			break;
		}
	}
	return out;
}

async function tryBackendQuery(query: string, limit: number, env: NodeJS.ProcessEnv): Promise<CodeIndexHit[]> {
	const base = (env.TEENVA_HARNESS_URL || env.TEENVA_API_URL || '').replace(/\/$/, '');
	const key = env.TEENVA_HARNESS_KEY || env.TEENVA_API_KEY || '';
	const userId = env.TEENVA_HARNESS_USER_ID || '';
	const repoId = env.TEENVA_HARNESS_REPO_ID || '';
	if (!base || !userId || !repoId) {
		return [];
	}
	try {
		const url = `${base.replace(/\/api$/, '')}/api/v1/agent-tools/code-index/query`;
		const res = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(key ? { Authorization: `Bearer ${key}` } : {}),
			},
			body: JSON.stringify({
				query,
				limit,
				context_tokens: DEFAULT_BUDGET,
				user_id: userId,
				repo_id: repoId,
			}),
			signal: AbortSignal.timeout(5_000),
		});
		if (!res.ok) {
			return [];
		}
		const data = await res.json() as { hits?: Array<Record<string, unknown>> };
		return (data.hits ?? []).map((h) => ({
			path: String(h.path ?? ''),
			symbol: String(h.symbol ?? ''),
			startLine: Number(h.start_line ?? h.startLine ?? 1),
			endLine: Number(h.end_line ?? h.endLine ?? h.start_line ?? h.startLine ?? 1),
			text: String(h.text ?? ''),
			score: Number(h.score ?? 0),
			lane: 'fts' as const,
		})).filter(h => h.path);
	} catch {
		return [];
	}
}

/** Prepend a retrieval block to the user prompt when non-empty. */
export function prependRetrieval(prompt: string, block: string): string {
	const trimmed = block.trim();
	if (!trimmed) {
		return prompt;
	}
	return `${trimmed}\n\n---\n\n${prompt}`;
}
