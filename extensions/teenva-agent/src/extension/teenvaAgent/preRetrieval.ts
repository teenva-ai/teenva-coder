/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { estimateTokens, hitExcerpt } from '../../../../../teenva-agent/src/code-index/context-pack.ts';
import type { CodeIndexHit } from '../../../../../teenva-agent/src/code-index/store.ts';
import { MIN_TURN_FLOOR } from '../../../../../teenva-agent/src/knowledge/protocol.ts';

/**
 * Decision logic for the automatic per-turn retrieval, kept free of `vscode` so it can be unit tested.
 * The editor-bound glue lives in `preRetrievalContext.ts`.
 */

export const PRE_RETRIEVAL_DEFAULT_TOKENS = 6000;
export const PRE_RETRIEVAL_MAX_TOKENS = 20_000;
/** The block never takes more than this share of the model's prompt window. */
export const PRE_RETRIEVAL_WINDOW_SHARE = 0.15;
/** A block this small carries no useful code. Below it the feature turns itself off for the turn. */
export const PRE_RETRIEVAL_MIN_TOKENS = 400;
export const PRE_RETRIEVAL_TIMEOUT_MS = 1500;
export const PRE_RETRIEVAL_HEADER = 'Relevant code (retrieved from the index)';
/** Longest piece of the user's message used as the query. A pasted log would only add noise. */
const MAX_QUERY_CHARS = 1200;

/** `teenva.agent.preRetrievalTokens`: unset or invalid gives the default, 0 or negative turns it off. */
export function normalizePreRetrievalTokens(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return PRE_RETRIEVAL_DEFAULT_TOKENS;
	}
	if (value <= 0) {
		return 0;
	}
	return Math.min(PRE_RETRIEVAL_MAX_TOKENS, Math.floor(value));
}

/**
 * The setting, capped to a share of the model's prompt window, leaving `MIN_TURN_FLOOR` for per-turn knowledge rules.
 * 0 means skip.
 */
export function effectivePreRetrievalBudget(setting: number, modelMaxPromptTokens?: number): number {
	if (setting <= 0) {
		return 0;
	}
	const capped = modelMaxPromptTokens && modelMaxPromptTokens > 0
		? Math.min(setting, Math.max(0, Math.floor(modelMaxPromptTokens * PRE_RETRIEVAL_WINDOW_SHARE) - MIN_TURN_FLOOR))
		: setting;
	return capped >= PRE_RETRIEVAL_MIN_TOKENS ? capped : 0;
}

const CHIT_CHAT = /^(hi|hello|hey|yo|thanks?|thank you|thx|ok(ay)?|yes|yep|yeah|no|nope|nah|sure|great|cool|nice|lgtm|continue|go on|go ahead|proceed|done|stop|retry|try again|do it|looks good|sounds good|perfect|awesome|got it)\b/i;
const STOP_WORDS = new Set([
	'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'are', 'was', 'were', 'you', 'your', 'can', 'could', 'would', 'should',
	'please', 'just', 'its', 'not', 'but', 'all', 'any', 'how', 'what', 'why', 'when', 'where', 'which', 'who', 'does', 'did', 'into', 'out',
	'about', 'there', 'then', 'them', 'they', 'will', 'want', 'need', 'make', 'let', 'use', 'get', 'some', 'more', 'like', 'also', 'now', 'here',
	'code', 'file', 'files', 'thing', 'things', 'something', 'again', 'still', 'fix', 'add', 'change', 'update', 'help', 'try', 'run',
]);

export interface PreRetrievalDecision {
	run: boolean;
	/** Why it was skipped, for logs and tests. */
	reason: string;
}

function looksLikeSymbolOrPath(token: string): boolean {
	return /[a-z][A-Z]/.test(token) || /[A-Za-z]_[A-Za-z]/.test(token) || /[\\/]/.test(token) || /\.[A-Za-z]{1,5}$/.test(token) || /^[A-Z][a-z]+[A-Z]/.test(token);
}

/**
 * Whether the user's message is worth a retrieval. Skips chit-chat, very short messages, slash commands, and
 * messages without a single content word or symbol to search for. Pure.
 */
export function shouldPreRetrieve(instruction: string, indexFileCount: number): PreRetrievalDecision {
	if (indexFileCount <= 0) {
		return { run: false, reason: 'index-empty' };
	}
	const text = instruction.trim();
	const tokens = text.split(/[^A-Za-z0-9_./\\-]+/).filter(Boolean);
	const hasSymbol = tokens.some(looksLikeSymbolOrPath);
	if (text.length < 12 && !hasSymbol) {
		return { run: false, reason: 'too-short' };
	}
	if (/^\/[A-Za-z][\w-]*(\s|$)/.test(text) && text.length < 80) {
		return { run: false, reason: 'slash-command' };
	}
	// An acknowledgement or a nudge ("ok continue", "thanks, looks good"), not a task.
	if (CHIT_CHAT.test(text) && tokens.length <= 5 && !hasSymbol) {
		return { run: false, reason: 'chit-chat' };
	}
	if (hasSymbol) {
		return { run: true, reason: 'symbol' };
	}
	const content = tokens.filter(token => token.length >= 3 && !STOP_WORDS.has(token.toLowerCase()));
	if (content.length < 2) {
		return { run: false, reason: 'no-signal' };
	}
	return { run: true, reason: 'content-words' };
}

/** The part of the user's message sent to the index. */
export function retrievalQuery(instruction: string): string {
	const text = instruction.replace(/\s+/g, ' ').trim();
	return text.length > MAX_QUERY_CHARS ? text.slice(0, MAX_QUERY_CHARS) : text;
}

export function instructionHash(instruction: string): string {
	return createHash('sha1').update(retrievalQuery(instruction)).digest('hex').slice(0, 16);
}

/** Cache key: same message, same index state, same budget gives the same block. A retry never recomputes it. */
export function preRetrievalKey(root: string, instruction: string, revision: string, budget: number): string {
	return `${root}\u0000${instructionHash(instruction)}\u0000${revision}\u0000${budget}`;
}

/** The labelled block placed in the prompt. Empty body gives an empty string, so nothing is injected. */
export function labelPreRetrievalBlock(packed: string): string {
	const body = packed.trim();
	if (!body) {
		return '';
	}
	return `# ${PRE_RETRIEVAL_HEADER}\n\nExcerpts found automatically for the user's latest request, best match first. They can be incomplete or out of date. Call explore_code to follow a symbol.\n\n${body}`;
}

/** Tokens the label itself costs, subtracted from the budget before packing so the whole block stays inside it. */
export function preRetrievalLabelTokens(): number {
	return estimateTokens(labelPreRetrievalBlock('x')) + 4;
}

interface CacheEntry {
	promise: Promise<string>;
	settled: boolean;
	value: string;
	at: number;
}

/**
 * Per-key cache of the pre-retrieval block, with a hard wait limit. The computation keeps running after the limit,
 * so the next render in the same turn (every tool round re-renders the prompt) finds it ready. A failure caches an
 * empty block for a short time so a broken index does not cost a timeout on every round.
 */
export class PreRetrievalCache {
	private readonly entries = new Map<string, CacheEntry>();

	constructor(private readonly maxEntries = 12, private readonly ttlMs = 10 * 60_000, private readonly now: () => number = Date.now) { }

	/** `onLate` receives the computation when it was not ready in time. */
	async get(key: string, compute: () => Promise<string>, timeoutMs: number, onLate?: (pending: Promise<string>) => void): Promise<string> {
		this.evict();
		let entry = this.entries.get(key);
		if (!entry) {
			const fresh: CacheEntry = { promise: Promise.resolve(''), settled: false, value: '', at: this.now() };
			fresh.promise = compute().then(value => value, () => '').then(value => {
				fresh.value = value;
				fresh.settled = true;
				fresh.at = this.now();
				return value;
			});
			this.entries.set(key, fresh);
			entry = fresh;
		}
		if (entry.settled) {
			return entry.value;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<string>(resolve => {
			timer = setTimeout(() => resolve(''), Math.max(0, timeoutMs));
		});
		try {
			const value = await Promise.race([entry.promise, timeout]);
			if (onLate && !entry.settled) {
				onLate(entry.promise);
			}
			return value;
		} finally {
			if (timer) {
				clearTimeout(timer);
			}
		}
	}

	size(): number {
		return this.entries.size;
	}

	private evict(): void {
		const cutoff = this.now() - this.ttlMs;
		for (const [key, entry] of this.entries) {
			if (entry.settled && entry.at < cutoff) {
				this.entries.delete(key);
			}
		}
		while (this.entries.size >= this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			this.entries.delete(oldest);
		}
	}
}

export interface HitSnippetOptions {
	/** How many of the top hits carry a snippet. Default 3. */
	count?: number;
	maxLines?: number;
	maxChars?: number;
	/** Source text for a hit, when the caller has read it. Falls back to the hit's own chunk text for chunk lanes. */
	snippetFor?: (hit: CodeIndexHit) => string | undefined;
}

const CHUNK_LANES = new Set<CodeIndexHit['lane']>(['fts', 'hash', 'neural', 'parent']);

/**
 * Grep-side formatting: one `path:line: [lane] symbol` line per hit, and a short indented snippet under the
 * best few. The pre-retrieval block carries the bulk, so this stays small.
 */
export function formatHitsWithSnippets(note: string, hits: readonly CodeIndexHit[], options: HitSnippetOptions = {}): string {
	const count = options.count ?? 3;
	const maxLines = options.maxLines ?? 6;
	const maxChars = options.maxChars ?? 360;
	const lines: string[] = [];
	let withSnippet = 0;
	for (const hit of hits) {
		lines.push(`${hit.path}:${hit.startLine}: [${hit.lane}] ${hit.symbol}`);
		if (withSnippet >= count) {
			continue;
		}
		const source = options.snippetFor?.(hit) ?? (CHUNK_LANES.has(hit.lane) && hit.text.includes('\n') ? hit.text : undefined);
		const excerpt = source ? hitExcerpt(source, maxLines, maxChars) : '';
		if (excerpt) {
			withSnippet++;
			lines.push(...excerpt.split('\n').map(line => `    ${line}`));
		}
	}
	return `${note}\n${lines.join('\n')}`;
}

const SYMBOL_NAME = /^[A-Za-z_$][\w$.]{0,79}$/;

/** Clean the `explore_code` arguments a model sent: bounded question, at most six well-formed symbol names. */
export function normalizeExploreInput(input: { question?: unknown; follow?: unknown }): { question: string; follow: string[] } {
	const question = typeof input.question === 'string' ? input.question.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
	const follow = Array.isArray(input.follow)
		? input.follow.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(item => SYMBOL_NAME.test(item))
		: [];
	return { question, follow: [...new Set(follow)].slice(0, 6) };
}
