import path from 'node:path';
import type { TeenvaHost } from './types.ts';

export const MEMORY_PATH = '.teenva/memories.md';
export const MEMORY_LINE_CAP = 200;

export async function readMemoryFile(host: TeenvaHost): Promise<string | undefined> {
	const resolved = path.resolve(host.workspaceRoot, MEMORY_PATH);
	const relative = path.relative(host.workspaceRoot, resolved);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	if (!(await host.fileExists(resolved))) {
		return undefined;
	}
	return host.readFile(resolved);
}

export async function readMemories(host: TeenvaHost): Promise<string | undefined> {
	const text = await readMemoryFile(host);
	if (text === undefined) {
		return undefined;
	}
	const lines = text.split('\n').slice(0, MEMORY_LINE_CAP);
	return lines.join('\n').trim() || undefined;
}

/** A memory is one durable fact. A checklist stays in todo_write. */
export function memoryRejection(fact: string): string | undefined {
	const text = fact.trim();
	if (!text) {
		return 'remember requires a fact';
	}
	if (text.includes('\n')) {
		return 'remember stores one fact. A task list belongs in todo_write.';
	}
	if (/^\s*(?:[-*]\s+\[[ xX]\]|TODO\b|\d+\.)/.test(text)) {
		return 'remember stores a durable fact. A task list belongs in todo_write.';
	}
	return undefined;
}

export function appendMemory(existing: string, fact: string): { text: string } | { error: string } {
	const rejected = memoryRejection(fact);
	if (rejected) {
		return { error: rejected };
	}
	const lines = existing.trim().length > 0 ? existing.replace(/\n$/, '').split('\n') : [];
	if (lines.length >= MEMORY_LINE_CAP) {
		return { error: `memories.md is at its ${MEMORY_LINE_CAP} line cap. Delete a line before adding one.` };
	}
	lines.push(fact.trim());
	return { text: `${lines.join('\n')}\n` };
}

// Relevance selection (checklist 6.10.F3) -----------------------------------------------------------------

/** Default character budget for the memories block. Small tasks are cut further by prompt-trim. */
export const MEMORY_RANK_MAX_CHARS = 6_000;
const PINNED = /\b(?:important|never|always|must|pinned)\b|^\s*(?:[-*]\s*)?(?:\[pin\]|📌|!)/i;
const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'it', 'this', 'that', 'with', 'be', 'as', 'at', 'by', 'do', 'we', 'i', 'you', 'my', 'me', 'please', 'can', 'use']);

export interface SelectMemoriesOptions {
	maxLines?: number;
	maxChars?: number;
}

/** `TEENVA_MEMORY_RANK=0` (or off/false) sends memories unranked, first lines first. Default on. */
export function memoryRankEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(?:0|off|false|no)$/i.test((env.TEENVA_MEMORY_RANK ?? '').trim());
}

function memoryTokens(text: string): string[] {
	const out: string[] = [];
	for (const raw of text.split(/[^A-Za-z0-9_]+/)) {
		if (raw.length < 2) {
			continue;
		}
		const lower = raw.toLowerCase();
		if (!STOPWORDS.has(lower)) {
			out.push(lower);
		}
		// Identifiers and paths: also index the parts (camelCase, snake_case), so `loginUser` meets "login".
		const parts = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/);
		if (parts.length > 1) {
			for (const part of parts) {
				const piece = part.toLowerCase();
				if (piece.length >= 2 && !STOPWORDS.has(piece)) {
					out.push(piece);
				}
			}
		}
	}
	return out;
}

interface MemoryItem {
	index: number;
	line: string;
	heading: number;
	pinned: boolean;
	score: number;
}

/**
 * Pick the memories that fit `maxLines` / `maxChars`, ranked by lexical relevance (BM25 over the memory
 * lines) to `query`, plus a small prior for later (newer) lines. Lines that say important / never / always /
 * must / pinned are kept first. Original order is kept, a section heading is kept with its lines, and a
 * footer says how many were left out. With no query, or when everything fits, the text is returned unchanged.
 */
export function selectMemories(memoriesText: string, query: string | undefined, options: SelectMemoriesOptions = {}): string {
	const maxLines = options.maxLines ?? MEMORY_LINE_CAP;
	const maxChars = options.maxChars ?? MEMORY_RANK_MAX_CHARS;
	const text = memoriesText.trim();
	const lines = memoriesText.split('\n');
	const unranked = lines.slice(0, MEMORY_LINE_CAP).join('\n').trim();
	const fits = text.split('\n').length <= maxLines && text.length <= maxChars;
	if (!memoryRankEnabled() || fits || !(query ?? '').trim()) {
		return unranked;
	}
	const queryTerms = new Set(memoryTokens(query ?? ''));
	const items: MemoryItem[] = [];
	const headings: string[] = [];
	for (const raw of lines) {
		const line = raw.replace(/\s+$/, '');
		if (!line.trim()) {
			continue;
		}
		if (/^#{1,6}\s/.test(line)) {
			headings.push(line);
			continue;
		}
		items.push({ index: items.length, line, heading: headings.length - 1, pinned: PINNED.test(line), score: 0 });
	}
	// BM25 over memory lines.
	const docs = items.map((item) => memoryTokens(item.line));
	const avgLength = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, docs.length) || 1;
	const docFrequency = new Map<string, number>();
	for (const doc of docs) {
		for (const term of new Set(doc)) {
			docFrequency.set(term, (docFrequency.get(term) ?? 0) + 1);
		}
	}
	items.forEach((item, position) => {
		const doc = docs[position];
		let score = 0;
		for (const term of queryTerms) {
			const tf = doc.filter((token) => token === term).length;
			if (tf === 0) {
				continue;
			}
			const df = docFrequency.get(term) ?? 0;
			const idf = Math.log(1 + (items.length - df + 0.5) / (df + 0.5));
			score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (doc.length / avgLength)));
		}
		// Small prior: newer lines (appended later) win ties and fill the budget when nothing matches.
		item.score = score + 0.3 * (position / Math.max(1, items.length - 1));
	});
	const total = items.length;
	const footerFor = (omitted: number) => `\n(${omitted} more memories omitted; read .teenva/memories.md for all)`;
	const footerReserve = footerFor(total).length + 1;
	const lineBudget = Math.max(0, maxLines - 1);
	const charBudget = Math.max(0, maxChars - footerReserve);
	const order = [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || b.index - a.index);
	const chosen = new Set<number>();
	const headingsUsed = new Set<number>();
	let usedChars = 0;
	let usedLines = 0;
	for (const item of order) {
		const needsHeading = item.heading >= 0 && !headingsUsed.has(item.heading);
		const cost = item.line.length + 1 + (needsHeading ? headings[item.heading].length + 1 : 0);
		const lineCost = 1 + (needsHeading ? 1 : 0);
		if (usedChars + cost > charBudget || usedLines + lineCost > lineBudget) {
			continue;
		}
		chosen.add(item.index);
		usedChars += cost;
		usedLines += lineCost;
		if (needsHeading) {
			headingsUsed.add(item.heading);
		}
	}
	const out: string[] = [];
	let currentHeading = -2;
	for (const item of items) {
		if (!chosen.has(item.index)) {
			continue;
		}
		if (item.heading !== currentHeading && item.heading >= 0) {
			out.push(headings[item.heading]);
		}
		currentHeading = item.heading;
		out.push(item.line);
	}
	const omitted = total - chosen.size;
	return omitted > 0 ? `${out.join('\n')}${footerFor(omitted)}` : out.join('\n');
}

/**
 * Memories for one task: reads the whole file and keeps the most relevant lines, instead of the first
 * 200. Same as `readMemories` when ranking is off (`TEENVA_MEMORY_RANK=0`), there is no query, or
 * everything fits. Wire as `readMemoriesForTask(options.host, userMessage)` in the runtime.
 */
export async function readMemoriesForTask(host: TeenvaHost, query: string | undefined, options: SelectMemoriesOptions = {}): Promise<string | undefined> {
	if (!memoryRankEnabled() || !(query ?? '').trim()) {
		return readMemories(host);
	}
	const text = await readMemoryFile(host);
	if (text === undefined) {
		return undefined;
	}
	return selectMemories(text, query, options) || undefined;
}
