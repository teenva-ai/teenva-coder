/**
 * Dedicated local vector store for neural embeddings (`.teenva/index/vectors.sqlite`).
 * Metadata / FTS / graph stay in `code.sqlite`. This DB is meaning-only.
 */

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CODE_INDEX_DIR } from './schema.ts';
import {
	NEURAL_EMBED_DIMS,
	NEURAL_EMBEDDER,
	cosine,
	decodeFloat32,
	encodeFloat32,
	type Embedder,
} from './embeddings.ts';

export const VECTOR_DB_NAME = 'vectors.sqlite';

const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY NOT NULL,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vectors (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	symbol TEXT NOT NULL,
	start_line INTEGER NOT NULL,
	text TEXT NOT NULL,
	content_hash TEXT NOT NULL,
	dims INTEGER NOT NULL,
	embedder TEXT NOT NULL,
	vector BLOB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS vectors_key ON vectors(path, start_line, symbol);
CREATE INDEX IF NOT EXISTS vectors_path ON vectors(path);
CREATE INDEX IF NOT EXISTS vectors_hash ON vectors(content_hash);
`;

export interface VectorRecord {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	contentHash: string;
	vector: number[];
}

export interface VectorHit {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	score: number;
}

export class VectorStore {
	readonly dbPath: string;
	private readonly db: DatabaseSync;
	readonly dims: number;
	readonly embedderId: string;

	constructor(dbPath: string, dims = NEURAL_EMBED_DIMS, embedderId = NEURAL_EMBEDDER) {
		this.dbPath = dbPath;
		this.dims = dims;
		this.embedderId = embedderId;
		mkdirSync(path.dirname(dbPath), { recursive: true });
		this.db = new DatabaseSync(dbPath);
		this.db.exec(DDL);
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('dims', String(dims));
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('embedder', embedderId);
	}

	static openWorkspace(workspaceRoot: string, dims?: number, embedderId?: string): VectorStore {
		const dbPath = path.join(workspaceRoot, '.teenva', CODE_INDEX_DIR, VECTOR_DB_NAME);
		return new VectorStore(dbPath, dims, embedderId);
	}

	close(): void {
		this.db.close();
	}

	count(): number {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM vectors').get() as { n: number } | undefined;
		return row?.n ?? 0;
	}

	countForPath(filePath: string): number {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM vectors WHERE path = ?').get(normalize(filePath)) as
			| { n: number }
			| undefined;
		return row?.n ?? 0;
	}

	removePath(filePath: string): void {
		this.db.prepare('DELETE FROM vectors WHERE path = ?').run(normalize(filePath));
	}

	removeMissing(keepPaths: Iterable<string>): number {
		const keep = new Set([...keepPaths].map(normalize));
		const rows = this.db.prepare('SELECT DISTINCT path FROM vectors').all() as Array<{ path: string }>;
		let removed = 0;
		for (const row of rows) {
			if (keep.has(row.path)) {
				continue;
			}
			this.removePath(row.path);
			removed++;
		}
		return removed;
	}

	upsertRecords(records: readonly VectorRecord[]): void {
		const tx = this.db.prepare('BEGIN IMMEDIATE');
		const commit = this.db.prepare('COMMIT');
		const rollback = this.db.prepare('ROLLBACK');
		const del = this.db.prepare('DELETE FROM vectors WHERE path = ? AND start_line = ? AND symbol = ?');
		const insert = this.db.prepare(
			`INSERT INTO vectors(path, symbol, start_line, text, content_hash, dims, embedder, vector)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		tx.run();
		try {
			for (const record of records) {
				if (record.vector.length !== this.dims) {
					continue;
				}
				const filePath = normalize(record.path);
				del.run(filePath, record.startLine, record.symbol);
				insert.run(
					filePath,
					record.symbol,
					record.startLine,
					record.text,
					record.contentHash,
					this.dims,
					this.embedderId,
					encodeFloat32(record.vector),
				);
			}
			commit.run();
		} catch (error) {
			rollback.run();
			throw error;
		}
	}

	/** Replace all vectors for one file. */
	replaceFile(filePath: string, records: readonly VectorRecord[]): void {
		const normalized = normalize(filePath);
		const tx = this.db.prepare('BEGIN IMMEDIATE');
		const commit = this.db.prepare('COMMIT');
		const rollback = this.db.prepare('ROLLBACK');
		tx.run();
		try {
			this.db.prepare('DELETE FROM vectors WHERE path = ?').run(normalized);
			const insert = this.db.prepare(
				`INSERT INTO vectors(path, symbol, start_line, text, content_hash, dims, embedder, vector)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			);
			for (const record of records) {
				if (record.vector.length !== this.dims) {
					continue;
				}
				insert.run(
					normalized,
					record.symbol,
					record.startLine,
					record.text,
					record.contentHash,
					this.dims,
					this.embedderId,
					encodeFloat32(record.vector),
				);
			}
			commit.run();
		} catch (error) {
			rollback.run();
			throw error;
		}
	}

	/**
	 * Brute-force cosine for small indexes. Above `ANN_BRUTE_LIMIT`, uses a
	 * coarse sign-bit LSH prefilter so we only fully score a candidate set
	 * (local ANN path without an external vector DB).
	 */
	query(queryVector: number[], limit = 12, queryHint = ''): VectorHit[] {
		if (queryVector.length !== this.dims) {
			return [];
		}
		const rows = this.db.prepare(
			'SELECT path, symbol, start_line, text, vector FROM vectors WHERE dims = ? AND embedder = ?',
		).all(this.dims, this.embedderId) as Array<{
			path: string;
			symbol: string;
			start_line: number;
			text: string;
			vector: Buffer;
		}>;
		const candidates = rows.length > ANN_BRUTE_LIMIT
			? prefilterCandidates(rows, queryVector, this.dims, textHint, ANN_CANDIDATE_CAP)
			: rows;
		const scored: VectorHit[] = [];
		for (const row of candidates) {
			const vector = decodeFloat32(row.vector, this.dims);
			if (!vector) {
				continue;
			}
			const score = cosine(queryVector, vector);
			if (score <= 0.15) {
				continue;
			}
			scored.push({
				path: row.path,
				symbol: row.symbol,
				startLine: row.start_line,
				text: row.text,
				score,
			});
		}
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);
		return scored.slice(0, limit);
	}

	/** Embed chunk texts and store. Returns how many vectors were written. */
	async embedAndStore(
		filePath: string,
		contentHash: string,
		chunks: ReadonlyArray<{ symbol: string; startLine: number; text: string }>,
		embedder: Embedder,
	): Promise<number> {
		if (!embedder.enabled || chunks.length === 0) {
			this.removePath(filePath);
			return 0;
		}
		const texts = chunks.map(chunk => `${chunk.symbol}\n${chunk.text}`.slice(0, 6_000));
		const vectors = await embedder.embed(texts);
		const records: VectorRecord[] = [];
		for (let index = 0; index < chunks.length; index++) {
			const vector = vectors[index];
			if (!vector || vector.length !== embedder.dims) {
				continue;
			}
			records.push({
				path: filePath,
				symbol: chunks[index].symbol,
				startLine: chunks[index].startLine,
				text: chunks[index].text,
				contentHash,
				vector,
			});
		}
		this.replaceFile(filePath, records);
		return records.length;
	}
}

export function vectorDbPath(workspaceRoot: string): string {
	return path.join(workspaceRoot, '.teenva', CODE_INDEX_DIR, VECTOR_DB_NAME);
}

/** Full cosine over all rows below this size; above it we LSH-prefilter. */
export const ANN_BRUTE_LIMIT = 800;
export const ANN_CANDIDATE_CAP = 400;

function prefilterCandidates<T extends { text: string; symbol: string; vector: Buffer }>(
	rows: T[],
	queryVector: number[],
	dims: number,
	textHint: string,
	cap: number,
): T[] {
	const queryBucket = lshBucket(queryVector, dims);
	const terms = textHint
		.toLowerCase()
		.split(/[^a-z0-9_]+/)
		.filter(term => term.length >= 3)
		.slice(0, 8);
	const bucketHits: T[] = [];
	const termHits: T[] = [];
	for (const row of rows) {
		const vector = decodeFloat32(row.vector, dims);
		if (!vector) {
			continue;
		}
		if (lshBucket(vector, dims) === queryBucket) {
			bucketHits.push(row);
		}
		if (terms.length > 0) {
			const hay = `${row.symbol} ${row.text}`.toLowerCase();
			if (terms.some(term => hay.includes(term))) {
				termHits.push(row);
			}
		}
	}
	const merged = new Set<T>();
	for (const row of [...termHits, ...bucketHits]) {
		merged.add(row);
		if (merged.size >= cap) {
			break;
		}
	}
	if (merged.size >= Math.min(64, cap / 4)) {
		return [...merged];
	}
	// Fall back to a stride sample so large indexes still return something.
	const stride = Math.max(1, Math.floor(rows.length / cap));
	return rows.filter((_, index) => index % stride === 0).slice(0, cap);
}

/** Coarse 16-bit sign sketch for candidate generation. */
function lshBucket(vector: number[], dims: number): number {
	let bits = 0;
	const step = Math.max(1, Math.floor(dims / 16));
	for (let index = 0; index < 16; index++) {
		const offset = index * step;
		if (offset >= vector.length) {
			break;
		}
		if (vector[offset] >= 0) {
			bits |= 1 << index;
		}
	}
	return bits;
}

function normalize(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}
