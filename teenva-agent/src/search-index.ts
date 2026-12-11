export interface SearchChunk {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	vector?: number[];
}

/** `trustworthy` is true only for `teenva-hash-v1` vectors stored with the chunks. */
export interface SearchIndex {
	trustworthy: boolean;
	embedder?: string;
	chunks: SearchChunk[];
}

export interface StoredChunk {
	symbol: string;
	startLine: number;
	text: string;
	vector: number[];
}

export interface StoredFile {
	chunks: StoredChunk[];
}

export interface StoredSearchIndex {
	embedder: string;
	files: Record<string, StoredFile>;
}

/** Local hashed embeddings. This is not a neural embedding model. */
export const LOCAL_EMBEDDER = 'teenva-hash-v1';
export const EMBED_DIMS = 64;

const SYMBOL = /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|def|fn)\s+([A-Za-z0-9_]+)/;
const QUESTION = /^(where|what|how|why|when|which|who)\b/i;
const STOP = new Set(['where', 'what', 'how', 'why', 'when', 'which', 'who', 'the', 'and', 'for', 'we', 'do', 'does', 'did', 'is', 'are', 'to', 'of', 'a', 'an', 'in', 'on', 'our']);

export function chunkSource(filePath: string, content: string): SearchChunk[] {
	const lines = content.split('\n');
	const chunks: SearchChunk[] = [];
	let start = 0;
	let symbol = filePath;
	const flush = (end: number) => {
		const text = lines.slice(start, end).join('\n').slice(0, 2_000);
		if (text.trim().length > 0) {
			chunks.push({ path: filePath, symbol, startLine: start + 1, text });
		}
	};
	for (let index = 0; index < lines.length; index++) {
		const match = SYMBOL.exec(lines[index].trim());
		if (!match) {
			continue;
		}
		if (index > start) {
			flush(index);
		}
		start = index;
		symbol = match[1] || filePath;
	}
	flush(lines.length);
	return chunks.slice(0, 40);
}

export function describeSearchIndex(index: SearchIndex | undefined): string {
	const count = index?.chunks.length ?? 0;
	if (!index || count === 0) {
		return 'Index: empty. Search is lexical.';
	}
	if (!indexIsTrusted(index)) {
		return `Index: ${count} chunks, not trustworthy. Search is lexical.`;
	}
	return `Index: ${count} chunks, embedder ${index.embedder}. A question can use semantic search.`;
}

export function queryLooksLikeQuestion(query: string): boolean {
	const text = query.trim();
	return text.endsWith('?') || QUESTION.test(text);
}

export function resolveSearchKind(input: {
	requested?: string;
	query: string;
	index?: SearchIndex;
}): { kind: 'lexical' | 'semantic'; note: string } {
	const index = input.index;
	const trustworthy = indexIsTrusted(index);
	const wantsSemantic = input.requested === 'semantic' || (input.requested !== 'lexical' && queryLooksLikeQuestion(input.query));
	if (wantsSemantic && trustworthy) {
		return { kind: 'semantic', note: 'Search: semantic.' };
	}
	if (wantsSemantic) {
		return { kind: 'lexical', note: `Search: lexical. ${describeSearchIndex(index)}` };
	}
	return { kind: 'lexical', note: 'Search: lexical.' };
}

export function rankChunks(query: string, chunks: readonly SearchChunk[], limit = 12): SearchChunk[] {
	const terms = termsOf(query);
	if (terms.length === 0) {
		return [];
	}
	if (chunks.length > 0 && chunks.every(chunk => chunk.vector?.length === EMBED_DIMS)) {
		const queryVector = embedText(query);
		const scored = chunks.map(chunk => {
			const overlap = sharedTermCount(terms, chunk);
			const vector = chunk.vector ?? [];
			return { chunk, overlap, score: overlap > 0 ? cosine(queryVector, vector) : 0 };
		}).filter(item => item.overlap > 0 && item.score > 0);
		scored.sort((a, b) => b.score - a.score || b.overlap - a.overlap || a.chunk.path.localeCompare(b.chunk.path) || a.chunk.startLine - b.chunk.startLine);
		return scored.slice(0, limit).map(item => item.chunk);
	}
	const scored = chunks.map(chunk => {
		const haystack = `${chunk.symbol} ${chunk.text}`.toLowerCase();
		let score = 0;
		for (const term of terms) {
			if (chunk.symbol.toLowerCase().includes(term)) {
				score += 3;
			} else if (haystack.includes(term)) {
				score += 1;
			}
		}
		return { chunk, score };
	}).filter(item => item.score > 0);
	scored.sort((a, b) => b.score - a.score || a.chunk.path.localeCompare(b.chunk.path) || a.chunk.startLine - b.chunk.startLine);
	return scored.slice(0, limit).map(item => item.chunk);
}

export function emptyStoredIndex(): StoredSearchIndex {
	return { embedder: LOCAL_EMBEDDER, files: {} };
}

export function withEmbeddings(chunks: SearchChunk[]): SearchChunk[] {
	return chunks.map(chunk => ({
		...chunk,
		vector: embedText(`${chunk.symbol} ${chunk.symbol} ${chunk.symbol}\n${chunk.text}`),
	}));
}

export function trustedIndex(chunks: SearchChunk[]): SearchIndex {
	const files: Record<string, StoredFile> = {};
	for (const chunk of withEmbeddings(chunks)) {
		const vector = chunk.vector;
		if (!vector) {
			continue;
		}
		const existing = files[chunk.path] ?? { chunks: [] };
		existing.chunks.push({ symbol: chunk.symbol, startLine: chunk.startLine, text: chunk.text, vector });
		files[chunk.path] = existing;
	}
	return searchIndexFromStored({ embedder: LOCAL_EMBEDDER, files });
}

export function upsertStoredFile(stored: StoredSearchIndex, filePath: string, content: string): StoredSearchIndex {
	const files = Object.fromEntries(Object.entries(stored.files));
	files[filePath] = {
		chunks: withEmbeddings(chunkSource(filePath, content)).map(chunk => ({
			symbol: chunk.symbol,
			startLine: chunk.startLine,
			text: chunk.text,
			vector: chunk.vector ?? [],
		})),
	};
	return { embedder: LOCAL_EMBEDDER, files };
}

export function serializeStoredIndex(stored: StoredSearchIndex): string {
	return `${JSON.stringify(stored)}\n`;
}

export function parseStoredIndex(raw: string): StoredSearchIndex | undefined {
	try {
		const record = asRecord(JSON.parse(raw));
		if (!record || typeof record.embedder !== 'string') {
			return undefined;
		}
		const filesRecord = asRecord(record.files);
		if (!filesRecord) {
			return undefined;
		}
		const files: Record<string, StoredFile> = {};
		for (const [filePath, value] of Object.entries(filesRecord)) {
			const parsed = parseStoredFile(value);
			if (!parsed) {
				return undefined;
			}
			files[filePath] = parsed;
		}
		return { embedder: record.embedder, files };
	} catch {
		return undefined;
	}
}

export function searchIndexFromStored(stored: StoredSearchIndex | undefined): SearchIndex {
	if (!stored || stored.embedder !== LOCAL_EMBEDDER) {
		return { trustworthy: false, embedder: stored?.embedder, chunks: [] };
	}
	const chunks: SearchChunk[] = [];
	for (const [filePath, file] of Object.entries(stored.files)) {
		for (const chunk of file.chunks) {
			if (chunk.vector.length !== EMBED_DIMS) {
				return { trustworthy: false, embedder: stored.embedder, chunks: [] };
			}
			chunks.push({ path: filePath, symbol: chunk.symbol, startLine: chunk.startLine, text: chunk.text, vector: chunk.vector });
		}
	}
	return { trustworthy: chunks.length > 0, embedder: LOCAL_EMBEDDER, chunks };
}

function indexIsTrusted(index: SearchIndex | undefined): boolean {
	if (!index?.trustworthy || index.embedder !== LOCAL_EMBEDDER || index.chunks.length === 0) {
		return false;
	}
	return index.chunks.every(chunk => chunk.vector?.length === EMBED_DIMS);
}

function termsOf(text: string): string[] {
	const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
	return split.toLowerCase().split(/[^a-z0-9_]+/).map(canonical).filter(term => term.length >= 3 && !STOP.has(term));
}

function canonical(term: string): string {
	let text = term;
	if (text.length > 5 && text.endsWith('ing')) {
		text = text.slice(0, -3);
	} else if (text.length > 4 && text.endsWith('ed')) {
		text = text.slice(0, -2);
	} else if (text.length > 4 && text.endsWith('es')) {
		text = text.slice(0, -2);
	} else if (text.length > 4 && text.endsWith('s') && !text.endsWith('ss')) {
		text = text.slice(0, -1);
	}
	if (text.length > 4 && text.endsWith('e')) {
		text = text.slice(0, -1);
	}
	return text;
}

function sharedTermCount(terms: readonly string[], chunk: SearchChunk): number {
	const haystack = termsOf(`${chunk.symbol} ${chunk.text}`);
	return terms.filter(term => haystack.includes(term)).length;
}

function embedText(text: string): number[] {
	const vector = new Array<number>(EMBED_DIMS).fill(0);
	for (const term of termsOf(text)) {
		const hash = fnv1a(term);
		const bucket = hash % EMBED_DIMS;
		const sign = (hash >>> 16) & 1 ? 1 : -1;
		vector[bucket] += sign;
	}
	return normalize(vector);
}

function cosine(left: readonly number[], right: readonly number[]): number {
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;
	const length = Math.min(left.length, right.length);
	for (let index = 0; index < length; index++) {
		dot += left[index] * right[index];
		leftNorm += left[index] * left[index];
		rightNorm += right[index] * right[index];
	}
	if (leftNorm === 0 || rightNorm === 0) {
		return 0;
	}
	return dot / Math.sqrt(leftNorm * rightNorm);
}

function normalize(vector: number[]): number[] {
	let norm = 0;
	for (const value of vector) {
		norm += value * value;
	}
	if (norm === 0) {
		return vector;
	}
	const scale = Math.sqrt(norm);
	return vector.map(value => Math.round((value / scale) * 10_000) / 10_000);
}

function fnv1a(text: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function parseStoredFile(value: unknown): StoredFile | undefined {
	const record = asRecord(value);
	if (!record || !Array.isArray(record.chunks)) {
		return undefined;
	}
	const chunks: StoredChunk[] = [];
	for (const item of record.chunks) {
		const chunk = asRecord(item);
		const vector = chunk ? asVector(chunk.vector) : undefined;
		if (!chunk || typeof chunk.symbol !== 'string' || typeof chunk.startLine !== 'number' || typeof chunk.text !== 'string' || !vector) {
			return undefined;
		}
		chunks.push({ symbol: chunk.symbol, startLine: chunk.startLine, text: chunk.text, vector });
	}
	return { chunks };
}

function asVector(value: unknown): number[] | undefined {
	if (!Array.isArray(value) || value.length !== EMBED_DIMS) {
		return undefined;
	}
	const vector: number[] = [];
	for (const item of value) {
		if (typeof item !== 'number' || Number.isNaN(item)) {
			return undefined;
		}
		vector.push(item);
	}
	return vector;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		return Object.fromEntries(Object.entries(value));
	}
	return undefined;
}
