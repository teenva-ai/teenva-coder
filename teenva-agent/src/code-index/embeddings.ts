/**
 * Neural embeddings for the code index via Ollama (qwen3-embedding:4b by default).
 * Falls back silently when the embedder is unavailable so indexing stays local-first.
 *
 * Two asymmetries matter for retrieval quality:
 *  - Qwen3-Embedding wants *queries* wrapped in an instruction and *documents* embedded plain
 *    (`embedQuery` / `embedDocument`). Stored vectors are documents, so they never carry the prefix.
 *  - Matryoshka dimensions: `TEENVA_EMBED_DIMS` truncates the vector and re-normalises it. The same
 *    function runs for documents and queries, so both always have the same length.
 */

export const NEURAL_EMBEDDER = 'qwen3-embedding:4b';
export const NEURAL_EMBED_DIMS = 2560;

/** The task sentence Qwen3-Embedding was trained with for code retrieval. */
export const DEFAULT_QUERY_TASK = 'Given a code search query, retrieve relevant code snippets that answer the query';

const MIN_EMBED_DIMS = 32;
const MAX_EMBED_DIMS = 8192;

export interface EmbedderConfig {
	baseUrl: string;
	model: string;
	dims: number;
	enabled: boolean;
	/**
	 * Task sentence or full template for queries. `null` or `''` disables the prefix. `undefined` picks the default
	 * for the model (Qwen3 only) or the `TEENVA_EMBED_QUERY_INSTRUCTION` env. A value containing `{query}` is a template.
	 */
	queryInstruction?: string | null;
	/** Injected for tests. */
	fetchImpl?: typeof fetch;
	/** Injected embed function (bypasses Ollama). */
	embedTexts?: (texts: string[]) => Promise<number[][]>;
}

export interface Embedder {
	readonly id: string;
	readonly dims: number;
	readonly enabled: boolean;
	/** Embeds documents (chunks). Kept for older callers; same as `embedDocument`. */
	embed(texts: string[]): Promise<number[][]>;
	/** Plain text, no instruction. This is what the vector store holds. */
	embedDocument?(texts: string[]): Promise<number[][]>;
	/** Search queries. Carries the model's query instruction when it has one. */
	embedQuery?(texts: string[]): Promise<number[][]>;
	/** False while a local model is missing or still loading. Omitted means ready. */
	ready?(): boolean;
	/** Query wait in milliseconds. Omitted means wait until the embedder answers. */
	queryTimeoutMs?: number;
}

/** Embed queries with `embedQuery` when the embedder has it, else with `embed`. */
export function embedQueries(embedder: Embedder, texts: string[]): Promise<number[][]> {
	return embedder.embedQuery ? embedder.embedQuery(texts) : embedder.embed(texts);
}

/** Embed documents with `embedDocument` when the embedder has it, else with `embed`. */
export function embedDocuments(embedder: Embedder, texts: string[]): Promise<number[][]> {
	return embedder.embedDocument ? embedder.embedDocument(texts) : embedder.embed(texts);
}

/** `TEENVA_EMBED_DIMS` as a validated integer, or the default when unset or out of range. */
export function resolveEmbedDims(raw: string | undefined, fallback = NEURAL_EMBED_DIMS): number {
	if (raw === undefined || raw.trim() === '') {
		return fallback;
	}
	const value = Number(raw);
	if (!Number.isInteger(value) || value < MIN_EMBED_DIMS || value > MAX_EMBED_DIMS) {
		return fallback;
	}
	return value;
}

/** Whether this model family is trained with a query-side instruction. */
export function modelWantsQueryInstruction(model: string): boolean {
	return /qwen3[-_ ]?embed/i.test(model);
}

/**
 * The instruction to put in front of queries: env override first, then the Qwen3 default, else none.
 * Returns the task sentence, a `{query}` template, or `undefined` for "no prefix".
 */
export function resolveQueryInstruction(model: string, env: Record<string, string | undefined> = process.env): string | undefined {
	const raw = env.TEENVA_EMBED_QUERY_INSTRUCTION;
	if (raw !== undefined) {
		const value = raw.trim();
		if (value === '' || /^(0|false|off|none)$/i.test(value)) {
			return undefined;
		}
		return value;
	}
	return modelWantsQueryInstruction(model) ? DEFAULT_QUERY_TASK : undefined;
}

/** Apply an instruction (task sentence or `{query}` template) to a query. No instruction returns the query unchanged. */
export function formatQueryForEmbedding(instruction: string | null | undefined, query: string): string {
	if (!instruction) {
		return query;
	}
	if (instruction.includes('{query}')) {
		return instruction.split('{query}').join(query);
	}
	return `Instruct: ${instruction}\nQuery: ${query}`;
}

let defaultConfig: EmbedderConfig = {
	baseUrl: process.env.TEENVA_EMBED_URL || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
	model: process.env.TEENVA_EMBED_MODEL || NEURAL_EMBEDDER,
	dims: resolveEmbedDims(process.env.TEENVA_EMBED_DIMS),
	enabled: process.env.TEENVA_NEURAL_EMBED !== '0',
};

export function configureEmbedder(partial: Partial<EmbedderConfig>): void {
	defaultConfig = { ...defaultConfig, ...partial };
}

export function getEmbedderConfig(): EmbedderConfig {
	return { ...defaultConfig };
}

export function createEmbedder(config: Partial<EmbedderConfig> = {}): Embedder {
	const cfg: EmbedderConfig = { ...defaultConfig, ...config };
	const instruction = cfg.queryInstruction === undefined
		? resolveQueryInstruction(cfg.model)
		: cfg.queryInstruction || undefined;
	const run = async (texts: string[]): Promise<number[][]> => {
		if (!cfg.enabled || texts.length === 0) {
			return [];
		}
		const cleaned = texts.map(text => text.slice(0, 8_000));
		const raw = cfg.embedTexts ? await cfg.embedTexts(cleaned) : await embedViaOllama(cleaned, cfg);
		// One shared finish for documents and queries: truncate to `dims`, then re-normalise.
		return raw.map(vector => (Array.isArray(vector) && vector.length > 0 ? normalize(vector, cfg.dims) : []));
	};
	return {
		id: cfg.model,
		dims: cfg.dims,
		enabled: cfg.enabled,
		embed: run,
		embedDocument: run,
		embedQuery: texts => run(texts.map(text => formatQueryForEmbedding(instruction, text))),
	};
}

async function embedViaOllama(texts: string[], cfg: EmbedderConfig): Promise<number[][]> {
	const fetchImpl = cfg.fetchImpl ?? fetch;
	const url = `${cfg.baseUrl.replace(/\/$/, '')}/api/embed`;
	try {
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model: cfg.model, input: texts }),
		});
		if (!response.ok) {
			return [];
		}
		const payload = await response.json() as { embeddings?: unknown };
		const rows = payload.embeddings;
		if (!Array.isArray(rows)) {
			return [];
		}
		const out: number[][] = [];
		for (const row of rows) {
			if (!Array.isArray(row) || row.length === 0) {
				out.push([]);
				continue;
			}
			if (!row.every((item: unknown) => typeof item === 'number')) {
				out.push([]);
				continue;
			}
			out.push(row as number[]);
		}
		return out;
	} catch {
		return [];
	}
}

/** Matryoshka truncation: keep the first `dims` components (zero-pad a shorter vector), then L2-normalise. */
export function truncateMatryoshka(vector: readonly number[], dims: number): number[] {
	return normalize(vector as number[], dims);
}

/** Truncate or pad to configured dims, then L2-normalize. */
export function normalize(vector: number[], dims = NEURAL_EMBED_DIMS): number[] {
	const sliced = vector.length === dims
		? vector
		: vector.length > dims
			? vector.slice(0, dims)
			: [...vector, ...Array(dims - vector.length).fill(0)];
	let norm = 0;
	for (const value of sliced) {
		norm += value * value;
	}
	norm = Math.sqrt(norm);
	if (norm === 0) {
		return sliced.map(() => 0);
	}
	return sliced.map(value => value / norm);
}

export function encodeFloat32(vector: number[]): Buffer {
	const buffer = Buffer.allocUnsafe(vector.length * 4);
	for (let index = 0; index < vector.length; index++) {
		buffer.writeFloatLE(vector[index], index * 4);
	}
	return buffer;
}

export function decodeFloat32(raw: Buffer | Uint8Array | null | undefined, dims: number): number[] | undefined {
	if (!raw) {
		return undefined;
	}
	const bytes = raw instanceof Buffer ? raw : Buffer.from(raw);
	if (bytes.byteLength !== dims * 4) {
		return undefined;
	}
	const out = new Array<number>(dims);
	for (let index = 0; index < dims; index++) {
		out[index] = bytes.readFloatLE(index * 4);
	}
	return out;
}

export function cosine(left: number[], right: number[]): number {
	const n = Math.min(left.length, right.length);
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;
	for (let index = 0; index < n; index++) {
		dot += left[index] * right[index];
		leftNorm += left[index] * left[index];
		rightNorm += right[index] * right[index];
	}
	if (leftNorm === 0 || rightNorm === 0) {
		return 0;
	}
	return dot / Math.sqrt(leftNorm * rightNorm);
}
