/**
 * Dedicated local vector store for neural embeddings (`vectors.sqlite` in the workspace index folder).
 * Metadata / FTS / graph stay in `code.sqlite`. This DB is meaning-only.
 *
 * Query path (see `ann.ts` for why this is not sqlite-vec):
 *  - up to `ANN_BRUTE_LIMIT` rows: exact cosine over the float32 rows;
 *  - above it: a lazily built in-memory int8 index (flat, then IVF multi-probe), kept in step with writes, followed by
 *    an exact float32 re-score of the best few candidates. Per query it reads only those candidates' blobs.
 *
 * Dimension safety: `meta.dims` / `meta.embedder` record what the rows were written with. Opening the store with other
 * dims or another embedder deletes the stale rows (they are re-embedded by `backfillNeural`), and every read also
 * filters on `dims` and `embedder`, so a query never compares vectors of different sizes.
 */

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnnIndex, quantizeInt8 } from './ann.ts';
import { workspaceIndexDir } from '../workspace-state.ts';
import {
	NEURAL_EMBED_DIMS,
	NEURAL_EMBEDDER,
	cosine,
	decodeFloat32,
	embedDocuments,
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
	vector BLOB NOT NULL,
	qvector BLOB,
	qscale REAL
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

export interface VectorStoreOptions {
	/** Live rows at which the in-memory index switches from a flat int8 scan to IVF. Default 4000. */
	ivfMinRows?: number;
	/** Cells to probe at least. */
	nprobe?: number;
	/** Train IVF cells in the background (default) instead of inside the first query that needs them. */
	backgroundTraining?: boolean;
	/** Largest in-memory int8 index in bytes. Default 192 MB; a bigger store pages the int8 column per query. */
	annMaxBytes?: number;
}

/** Full cosine over all rows at or below this size; above it the ANN index takes over. */
export const ANN_BRUTE_LIMIT = 800;
/** Rows kept after the approximate pass, as a multiple of the requested limit, then re-scored exactly. */
const RESCORE_FACTOR = 8;
const MIN_RESCORE = 64;
const DEFAULT_ANN_MAX_BYTES = 192 * 1024 * 1024;
/** Kept for callers that referenced it; the approximate pass now returns `RESCORE_FACTOR x limit` candidates. */
export const ANN_CANDIDATE_CAP = 400;
const SCORE_FLOOR = 0.15;

export class VectorStore {
	readonly dbPath: string;
	private readonly db: DatabaseSync;
	readonly dims: number;
	readonly embedderId: string;
	/** Rows deleted at open because they were written with other dims or another embedder. */
	readonly invalidatedRows: number;
	private readonly options: VectorStoreOptions;
	private ann?: AnnIndex;
	private annDataVersion = -1;

	constructor(dbPath: string, dims = NEURAL_EMBED_DIMS, embedderId = NEURAL_EMBEDDER, options: VectorStoreOptions = {}) {
		this.dbPath = dbPath;
		this.dims = dims;
		this.embedderId = embedderId;
		this.options = options;
		mkdirSync(path.dirname(dbPath), { recursive: true });
		this.db = new DatabaseSync(dbPath);
		this.db.exec(DDL);
		this.migrate();
		const previous = this.readMeta();
		let invalidated = 0;
		if (
			(previous.dims !== undefined && previous.dims !== String(dims))
			|| (previous.embedder !== undefined && previous.embedder !== embedderId)
		) {
			// Rows of another size or model are useless to this embedder and would also block re-embedding
			// (`countForPath` would say the file is done). Drop them; `backfillNeural` fills the store again.
			const result = this.db.prepare('DELETE FROM vectors WHERE dims != ? OR embedder != ?').run(dims, embedderId);
			invalidated = Number(result.changes);
		}
		this.invalidatedRows = invalidated;
		const put = this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)');
		put.run('dims', String(dims));
		put.run('embedder', embedderId);
		put.run('quantization', 'int8-symmetric-v1');
	}

	static openWorkspace(workspaceRoot: string, dims?: number, embedderId?: string, options?: VectorStoreOptions): VectorStore {
		const dbPath = path.join(workspaceIndexDir(workspaceRoot), VECTOR_DB_NAME);
		return new VectorStore(dbPath, dims, embedderId, options);
	}

	close(): void {
		this.ann = undefined;
		this.db.close();
	}

	private migrate(): void {
		const columns = (this.db.prepare('PRAGMA table_info(vectors)').all() as Array<{ name: string }>).map(row => row.name);
		if (!columns.includes('qvector')) {
			this.db.exec('ALTER TABLE vectors ADD COLUMN qvector BLOB');
		}
		if (!columns.includes('qscale')) {
			this.db.exec('ALTER TABLE vectors ADD COLUMN qscale REAL');
		}
	}

	private readMeta(): { dims?: string; embedder?: string } {
		const rows = this.db.prepare("SELECT key, value FROM meta WHERE key IN ('dims', 'embedder')").all() as Array<{ key: string; value: string }>;
		const out: { dims?: string; embedder?: string } = {};
		for (const row of rows) {
			if (row.key === 'dims') {
				out.dims = row.value;
			} else if (row.key === 'embedder') {
				out.embedder = row.value;
			}
		}
		return out;
	}

	/** Rows usable by this store (matching dims and embedder). */
	count(): number {
		if (this.ann && this.annDataVersion === this.dataVersion()) {
			return this.ann.size;
		}
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM vectors WHERE dims = ? AND embedder = ?').get(this.dims, this.embedderId) as
			| { n: number }
			| undefined;
		return row?.n ?? 0;
	}

	countForPath(filePath: string): number {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM vectors WHERE path = ? AND dims = ? AND embedder = ?')
			.get(normalize(filePath), this.dims, this.embedderId) as { n: number } | undefined;
		return row?.n ?? 0;
	}

	vectorsForPath(filePath: string): Array<{ symbol: string; startLine: number; vector: number[] }> {
		const rows = this.db.prepare(
			'SELECT symbol, start_line, vector FROM vectors WHERE path = ? AND dims = ? AND embedder = ?',
		).all(normalize(filePath), this.dims, this.embedderId) as Array<{ symbol: string; start_line: number; vector: Buffer }>;
		const out: Array<{ symbol: string; startLine: number; vector: number[] }> = [];
		for (const row of rows) {
			const vector = decodeFloat32(row.vector, this.dims);
			if (vector) {
				out.push({ symbol: row.symbol, startLine: row.start_line, vector });
			}
		}
		return out;
	}

	/** Diagnostics for tests and the status line. */
	stats(): { rows: number; annLoaded: boolean; usesIvf: boolean; cells: number; annBytes: number } {
		return {
			rows: this.count(),
			annLoaded: this.ann !== undefined,
			usesIvf: this.ann?.usesIvf ?? false,
			cells: this.ann?.cellCount ?? 0,
			annBytes: this.ann?.bytes ?? 0,
		};
	}

	removePath(filePath: string): void {
		const normalized = normalize(filePath);
		const ids = this.ann ? this.idsWhere('path = ?', [normalized]) : [];
		this.db.prepare('DELETE FROM vectors WHERE path = ?').run(normalized);
		this.forget(ids);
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
		const find = this.db.prepare('SELECT id FROM vectors WHERE path = ? AND start_line = ? AND symbol = ?');
		const del = this.db.prepare('DELETE FROM vectors WHERE path = ? AND start_line = ? AND symbol = ?');
		const removedIds: number[] = [];
		const added: Array<{ id: number; vector: number[] }> = [];
		tx.run();
		try {
			for (const record of records) {
				if (record.vector.length !== this.dims) {
					continue;
				}
				const filePath = normalize(record.path);
				if (this.ann) {
					for (const row of find.all(filePath, record.startLine, record.symbol) as Array<{ id: number }>) {
						removedIds.push(Number(row.id));
					}
				}
				del.run(filePath, record.startLine, record.symbol);
				const id = this.insertRow(filePath, record);
				added.push({ id, vector: record.vector });
			}
			commit.run();
		} catch (error) {
			rollback.run();
			throw error;
		}
		this.forget(removedIds);
		this.remember(added);
	}

	/** Replace all vectors for one file. */
	replaceFile(filePath: string, records: readonly VectorRecord[]): void {
		const normalized = normalize(filePath);
		const removedIds = this.ann ? this.idsWhere('path = ?', [normalized]) : [];
		const added: Array<{ id: number; vector: number[] }> = [];
		const tx = this.db.prepare('BEGIN IMMEDIATE');
		const commit = this.db.prepare('COMMIT');
		const rollback = this.db.prepare('ROLLBACK');
		tx.run();
		try {
			this.db.prepare('DELETE FROM vectors WHERE path = ?').run(normalized);
			for (const record of records) {
				if (record.vector.length !== this.dims) {
					continue;
				}
				added.push({ id: this.insertRow(normalized, record), vector: record.vector });
			}
			commit.run();
		} catch (error) {
			rollback.run();
			throw error;
		}
		this.forget(removedIds);
		this.remember(added);
	}

	private insertRow(filePath: string, record: VectorRecord): number {
		const quantized = quantizeInt8(record.vector);
		const result = this.db.prepare(
			`INSERT INTO vectors(path, symbol, start_line, text, content_hash, dims, embedder, vector, qvector, qscale)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			filePath,
			record.symbol,
			record.startLine,
			record.text,
			record.contentHash,
			this.dims,
			this.embedderId,
			encodeFloat32(record.vector),
			Buffer.from(quantized.codes.buffer, quantized.codes.byteOffset, quantized.codes.byteLength),
			quantized.scale,
		);
		return Number(result.lastInsertRowid);
	}

	private idsWhere(clause: string, params: Array<string | number>): number[] {
		return (this.db.prepare(`SELECT id FROM vectors WHERE ${clause}`).all(...params) as Array<{ id: number }>).map(row => Number(row.id));
	}

	private forget(ids: readonly number[]): void {
		if (!this.ann) {
			return;
		}
		for (const id of ids) {
			this.ann.remove(id);
		}
		if (this.ann.deadRatio > 0.35) {
			this.ann = undefined;
		}
	}

	private remember(rows: ReadonlyArray<{ id: number; vector: number[] }>): void {
		if (!this.ann) {
			return;
		}
		for (const row of rows) {
			this.ann.add(row.id, row.vector);
		}
	}

	/**
	 * Cosine top-k. Exact up to `ANN_BRUTE_LIMIT` rows; above it int8 ANN candidates are re-scored with the exact
	 * float32 vectors. `queryHint` is accepted for older callers and no longer used.
	 */
	query(queryVector: number[], limit = 12, _queryHint = ''): VectorHit[] {
		if (queryVector.length !== this.dims || limit <= 0) {
			return [];
		}
		// A loaded, current index knows its row count; counting in SQL would scan the whole table on every query.
		const rows = this.count();
		if (rows === 0) {
			return [];
		}
		if (rows <= ANN_BRUTE_LIMIT) {
			return this.exact(queryVector, limit);
		}
		const index = this.ensureAnn(rows);
		if (!index) {
			return this.scanPaged(queryVector, limit);
		}
		const want = Math.max(limit * RESCORE_FACTOR, MIN_RESCORE);
		const candidates = index.search(Float32Array.from(queryVector), want);
		return this.rescore(queryVector, candidates.map(candidate => candidate.id), limit);
	}

	/** Load the in-memory index and finish training its cells. Safe to call idle after a build. Never throws. */
	async warm(): Promise<void> {
		try {
			const rows = this.count();
			if (rows > ANN_BRUTE_LIMIT) {
				await this.ensureAnn(rows)?.warm();
			}
		} catch {
			// A failed warm-up just means the first query pays for it.
		}
	}

	/** Approximate candidate ids (no float re-score). Used by the benchmark to measure the ANN stage alone. */
	annCandidateIds(queryVector: number[], want: number, probes?: number): number[] {
		const index = this.ensureAnn(this.count());
		return index ? index.search(Float32Array.from(queryVector), want, probes).map(candidate => candidate.id) : [];
	}

	private exact(queryVector: number[], limit: number): VectorHit[] {
		const rows = this.db.prepare(
			'SELECT path, symbol, start_line, text, vector FROM vectors WHERE dims = ? AND embedder = ?',
		).all(this.dims, this.embedderId) as Array<{ path: string; symbol: string; start_line: number; text: string; vector: Buffer }>;
		return this.rank(queryVector, rows, limit);
	}

	private rescore(queryVector: number[], ids: readonly number[], limit: number): VectorHit[] {
		if (ids.length === 0) {
			return [];
		}
		const placeholders = ids.map(() => '?').join(',');
		const rows = this.db.prepare(
			`SELECT path, symbol, start_line, text, vector FROM vectors WHERE dims = ? AND embedder = ? AND id IN (${placeholders})`,
		).all(this.dims, this.embedderId, ...ids) as Array<{ path: string; symbol: string; start_line: number; text: string; vector: Buffer }>;
		return this.rank(queryVector, rows, limit);
	}

	private rank(
		queryVector: number[],
		rows: ReadonlyArray<{ path: string; symbol: string; start_line: number; text: string; vector: Buffer }>,
		limit: number,
	): VectorHit[] {
		const scored: VectorHit[] = [];
		for (const row of rows) {
			const vector = decodeFloat32(row.vector, this.dims);
			if (!vector) {
				continue;
			}
			const score = cosine(queryVector, vector);
			if (score <= SCORE_FLOOR) {
				continue;
			}
			scored.push({ path: row.path, symbol: row.symbol, startLine: row.start_line, text: row.text, score });
		}
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);
		return scored.slice(0, limit);
	}

	/** A store too big for the in-memory index: page the int8 column and keep a running top-k. No full float decode. */
	private scanPaged(queryVector: number[], limit: number): VectorHit[] {
		const query = Float32Array.from(queryVector);
		const want = Math.max(limit * RESCORE_FACTOR, MIN_RESCORE);
		const best: Array<{ id: number; score: number }> = [];
		let after = 0;
		const page = this.db.prepare(
			`SELECT id, qvector, qscale FROM vectors WHERE id > ? AND dims = ? AND embedder = ? AND qvector IS NOT NULL ORDER BY id LIMIT 4000`,
		);
		for (;;) {
			const rows = page.all(after, this.dims, this.embedderId) as Array<{ id: number; qvector: Buffer; qscale: number }>;
			if (rows.length === 0) {
				break;
			}
			for (const row of rows) {
				after = Number(row.id);
				if (row.qvector.byteLength !== this.dims) {
					continue;
				}
				const codes = new Int8Array(row.qvector.buffer, row.qvector.byteOffset, this.dims);
				let sum = 0;
				for (let index = 0; index < this.dims; index++) {
					sum += query[index] * codes[index];
				}
				const score = sum * row.qscale;
				if (best.length < want) {
					best.push({ id: Number(row.id), score });
					best.sort((a, b) => a.score - b.score);
				} else if (score > best[0].score) {
					best[0] = { id: Number(row.id), score };
					best.sort((a, b) => a.score - b.score);
				}
			}
		}
		return this.rescore(queryVector, best.map(item => item.id), limit);
	}

	private dataVersion(): number {
		const row = this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
		return Number(row?.data_version ?? 0);
	}

	/** The in-memory index, loading it on first use. Undefined when it would not fit the memory cap. */
	private ensureAnn(rows: number): AnnIndex | undefined {
		const version = this.dataVersion();
		if (this.ann && this.annDataVersion !== version) {
			// Another connection (a second window, a backfill process) wrote to the file. Start over.
			this.ann = undefined;
		}
		if (this.ann) {
			return this.ann;
		}
		const maxBytes = this.options.annMaxBytes ?? DEFAULT_ANN_MAX_BYTES;
		if (rows * this.dims > maxBytes) {
			return undefined;
		}
		const index = new AnnIndex({
			dims: this.dims,
			ivfMinRows: this.options.ivfMinRows,
			nprobe: this.options.nprobe,
			// Queries scan flat while the cells train in 12 ms slices; they never wait for training.
			background: this.options.backgroundTraining ?? true,
		});
		const quantized = this.db.prepare(
			'SELECT id, qvector, qscale FROM vectors WHERE dims = ? AND embedder = ? AND qvector IS NOT NULL',
		).all(this.dims, this.embedderId) as Array<{ id: number; qvector: Buffer; qscale: number }>;
		for (const row of quantized) {
			if (row.qvector.byteLength !== this.dims) {
				continue;
			}
			// Copy: the Buffer may be a view into a pooled ArrayBuffer that SQLite reuses.
			index.addQuantized(Number(row.id), new Int8Array(new Uint8Array(row.qvector).buffer), row.qscale);
		}
		// Rows written before the int8 column existed: quantize once and persist, so the next load skips the blobs.
		const legacy = this.db.prepare(
			'SELECT id, vector FROM vectors WHERE dims = ? AND embedder = ? AND qvector IS NULL',
		).all(this.dims, this.embedderId) as Array<{ id: number; vector: Buffer }>;
		if (legacy.length > 0) {
			const update = this.db.prepare('UPDATE vectors SET qvector = ?, qscale = ? WHERE id = ?');
			this.db.exec('BEGIN IMMEDIATE');
			try {
				for (const row of legacy) {
					const vector = decodeFloat32(row.vector, this.dims);
					if (!vector) {
						continue;
					}
					const q = quantizeInt8(vector);
					update.run(Buffer.from(q.codes.buffer, q.codes.byteOffset, q.codes.byteLength), q.scale, Number(row.id));
					index.addQuantized(Number(row.id), q.codes, q.scale);
				}
				this.db.exec('COMMIT');
			} catch {
				this.db.exec('ROLLBACK');
			}
		}
		this.ann = index;
		// Read the version after our own legacy upgrade writes so they do not look like another connection's.
		this.annDataVersion = this.dataVersion();
		return index;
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
		const vectors = await embedDocuments(embedder, texts);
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
	return path.join(workspaceIndexDir(workspaceRoot), VECTOR_DB_NAME);
}

function normalize(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}
