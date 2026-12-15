/**
 * Neural embeddings for the code index via Ollama (qwen3-embedding:4b by default).
 * Falls back silently when the embedder is unavailable so indexing stays local-first.
 */

export const NEURAL_EMBEDDER = 'qwen3-embedding:4b';
export const NEURAL_EMBED_DIMS = 2560;

export interface EmbedderConfig {
	baseUrl: string;
	model: string;
	dims: number;
	enabled: boolean;
	/** Injected for tests. */
	fetchImpl?: typeof fetch;
	/** Injected embed function (bypasses Ollama). */
	embedTexts?: (texts: string[]) => Promise<number[][]>;
}

export interface Embedder {
	readonly id: string;
	readonly dims: number;
	readonly enabled: boolean;
	embed(texts: string[]): Promise<number[][]>;
}

let defaultConfig: EmbedderConfig = {
	baseUrl: process.env.TEENVA_EMBED_URL || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
	model: process.env.TEENVA_EMBED_MODEL || NEURAL_EMBEDDER,
	dims: Number(process.env.TEENVA_EMBED_DIMS || NEURAL_EMBED_DIMS) || NEURAL_EMBED_DIMS,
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
	return {
		id: cfg.model,
		dims: cfg.dims,
		enabled: cfg.enabled,
		async embed(texts: string[]): Promise<number[][]> {
			if (!cfg.enabled || texts.length === 0) {
				return [];
			}
			const cleaned = texts.map(text => text.slice(0, 8_000));
			if (cfg.embedTexts) {
				return cfg.embedTexts(cleaned);
			}
			return embedViaOllama(cleaned, cfg);
		},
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
			out.push(normalize(row as number[], cfg.dims));
		}
		return out;
	} catch {
		return [];
	}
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
