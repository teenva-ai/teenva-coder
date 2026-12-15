import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { queryLooksLikeQuestion, rankChunks, type SearchChunk } from '../search-index.ts';
import {
	CODE_INDEX_DDL,
	CODE_INDEX_DB_NAME,
	CODE_INDEX_DIR,
	CODE_INDEX_EMBEDDER,
	CODE_INDEX_NEURAL_EMBEDDER,
	CODE_INDEX_SCHEMA_VERSION,
} from './schema.ts';
import {
	contentHash,
	decodeVector,
	encodeVector,
	extractFile,
	extractFileAsync,
	type ExtractedChunk,
	type ExtractedFile,
	type ExtractedImport,
	type ExtractedRef,
	type ExtractedSymbol,
} from './extract.ts';
import { createEmbedder, type Embedder } from './embeddings.ts';
import {
	emptyAliasResolver,
	inferPythonRoots,
	parseTsconfigPaths,
	type AliasResolver,
} from './resolve-aliases.ts';
import { rerankHits } from './rerank.ts';
import { VectorStore } from './vector-store.ts';

export interface CodeIndexHit {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	lane: 'path' | 'symbol' | 'fts' | 'hash' | 'graph' | 'ref' | 'neural' | 'parent' | 'related';
	score: number;
}

export interface CodeIndexQueryResult {
	hits: CodeIndexHit[];
	fileCount: number;
	source: 'local' | 'remote';
	note: string;
	/** Wall time for this query path in milliseconds when measured. */
	latencyMs?: number;
}

export interface CodeIndexNeuralVector {
	symbol: string;
	startLine: number;
	vector: number[];
}

export interface CodeIndexUpsertResult {
	path: string;
	contentHash: string;
	changed: boolean;
	symbols: ExtractedSymbol[];
	chunks: ExtractedChunk[];
	imports: ExtractedImport[];
	refs: ExtractedRef[];
	/** Neural vectors written for this file (0 when embedder offline). */
	neuralCount?: number;
	neuralVectors?: CodeIndexNeuralVector[];
}

type SqlDatabase = DatabaseSync;

export class CodeIndexStore {
	readonly dbPath: string;
	readonly vectorStore: VectorStore;
	private readonly db: SqlDatabase;
	private embedder: Embedder;
	private aliases: AliasResolver;
	private readonly workspaceRoot?: string;

	constructor(dbPath: string, vectorStore?: VectorStore, embedder?: Embedder, workspaceRoot?: string) {
		this.dbPath = dbPath;
		this.workspaceRoot = workspaceRoot;
		mkdirSync(path.dirname(dbPath), { recursive: true });
		this.db = new DatabaseSync(dbPath);
		this.db.exec(CODE_INDEX_DDL);
		this.embedder = embedder ?? createEmbedder();
		this.vectorStore = vectorStore ?? new VectorStore(
			path.join(path.dirname(dbPath), 'vectors.sqlite'),
			this.embedder.dims,
			this.embedder.id || CODE_INDEX_NEURAL_EMBEDDER,
		);
		this.aliases = workspaceRoot ? loadWorkspaceAliases(workspaceRoot) : emptyAliasResolver();
		this.ensureMeta();
	}

	static openWorkspace(workspaceRoot: string, embedder?: Embedder): CodeIndexStore {
		const dbPath = path.join(workspaceRoot, '.teenva', CODE_INDEX_DIR, CODE_INDEX_DB_NAME);
		const embed = embedder ?? createEmbedder();
		const vectors = VectorStore.openWorkspace(workspaceRoot, embed.dims, embed.id || CODE_INDEX_NEURAL_EMBEDDER);
		return new CodeIndexStore(dbPath, vectors, embed, workspaceRoot);
	}

	setEmbedder(embedder: Embedder): void {
		this.embedder = embedder;
	}

	setAliases(aliases: AliasResolver): void {
		this.aliases = aliases;
	}

	refreshAliases(): void {
		if (this.workspaceRoot) {
			this.aliases = loadWorkspaceAliases(this.workspaceRoot, this.pathSet());
		}
	}

	close(): void {
		this.vectorStore.close();
		this.db.close();
	}

	fileCount(): number {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number } | undefined;
		return row?.n ?? 0;
	}

	getContentHash(filePath: string): string | undefined {
		const row = this.db.prepare('SELECT content_hash FROM files WHERE path = ?').get(normalizePath(filePath)) as
			| { content_hash: string }
			| undefined;
		return row?.content_hash;
	}

	listPaths(): string[] {
		const rows = this.db.prepare('SELECT path FROM files ORDER BY path').all() as Array<{ path: string }>;
		return rows.map(row => row.path);
	}

	/** Upsert one file (regex extract). Prefer `upsertFileAsync` for Tree-sitter. */
	upsertFile(filePath: string, content: string, mtimeMs = Date.now()): CodeIndexUpsertResult {
		const early = this.skipUnchanged(filePath, content, mtimeMs);
		if (early) {
			return early;
		}
		const known = this.pathSet();
		this.aliases = {
			...this.aliases,
			pythonRoots: this.aliases.pythonRoots.length > 0 ? this.aliases.pythonRoots : inferPythonRoots(known),
		};
		return this.commitExtracted(extractFile(filePath, content, known, this.aliases), mtimeMs);
	}

	/** Upsert with Tree-sitter AST when available; regex fallback; neural embed when online. */
	async upsertFileAsync(filePath: string, content: string, mtimeMs = Date.now()): Promise<CodeIndexUpsertResult> {
		const early = this.skipUnchanged(filePath, content, mtimeMs);
		if (early) {
			return early;
		}
		const known = this.pathSet();
		this.aliases = {
			...this.aliases,
			pythonRoots: this.aliases.pythonRoots.length > 0 ? this.aliases.pythonRoots : inferPythonRoots(known),
		};
		const result = this.commitExtracted(await extractFileAsync(filePath, content, known, this.aliases), mtimeMs);
		if (result.changed) {
			const neural = await this.embedFileNeural(result.path, result.contentHash, result.chunks);
			result.neuralCount = neural.count;
			result.neuralVectors = neural.vectors;
		}
		return result;
	}

	/** Force neural re-embed for one file's stored chunks. */
	async embedFileNeural(
		filePath: string,
		contentHash: string,
		chunks: readonly ExtractedChunk[],
	): Promise<{ count: number; vectors: CodeIndexNeuralVector[] }> {
		try {
			if (!this.embedder.enabled || chunks.length === 0) {
				this.vectorStore.removePath(filePath);
				return { count: 0, vectors: [] };
			}
			const texts = chunks.map(chunk => `${chunk.symbol}\n${chunk.text}`.slice(0, 6_000));
			const embedded = await this.embedder.embed(texts);
			const vectors: CodeIndexNeuralVector[] = [];
			const records = [];
			for (let index = 0; index < chunks.length; index++) {
				const vector = embedded[index];
				if (!vector || vector.length !== this.embedder.dims) {
					continue;
				}
				vectors.push({ symbol: chunks[index].symbol, startLine: chunks[index].startLine, vector });
				records.push({
					path: filePath,
					symbol: chunks[index].symbol,
					startLine: chunks[index].startLine,
					text: chunks[index].text,
					contentHash,
					vector,
				});
			}
			this.vectorStore.replaceFile(filePath, records);
			return { count: vectors.length, vectors };
		} catch {
			return { count: 0, vectors: [] };
		}
	}

	/** Hash-only short circuit so rebuilds skip Tree-sitter for unchanged files. */
	private skipUnchanged(filePath: string, content: string, mtimeMs: number): CodeIndexUpsertResult | undefined {
		const normalized = normalizePath(filePath);
		const hash = contentHash(content);
		if (this.getContentHash(normalized) !== hash) {
			return undefined;
		}
		this.db.prepare('UPDATE files SET mtime_ms = ? WHERE path = ?').run(mtimeMs, normalized);
		return {
			path: normalized,
			contentHash: hash,
			changed: false,
			symbols: [],
			chunks: [],
			imports: [],
			refs: [],
		};
	}

	private pathSet(): Set<string> {
		return new Set(this.listPaths());
	}

	/** One-hop import neighbors for a path or symbol query. */
	relatedFiles(query: string, limit = 12): CodeIndexHit[] {
		return this.queryGraph(query, limit);
	}

	/** Apply a pre-extracted payload (editor sync → backend, or tests). */
	upsertExtracted(extracted: ExtractedFile, mtimeMs = Date.now()): CodeIndexUpsertResult {
		return this.commitExtracted(extracted, mtimeMs);
	}

	private commitExtracted(extracted: ExtractedFile, mtimeMs: number): CodeIndexUpsertResult {
		const existing = this.getContentHash(extracted.path);
		if (existing === extracted.contentHash) {
			this.db.prepare('UPDATE files SET mtime_ms = ? WHERE path = ?').run(mtimeMs, extracted.path);
			return {
				path: extracted.path,
				contentHash: extracted.contentHash,
				changed: false,
				symbols: extracted.symbols,
				chunks: extracted.chunks,
				imports: extracted.imports,
				refs: extracted.refs,
			};
		}
		this.replaceFile(extracted, mtimeMs);
		return {
			path: extracted.path,
			contentHash: extracted.contentHash,
			changed: true,
			symbols: extracted.symbols,
			chunks: extracted.chunks,
			imports: extracted.imports,
			refs: extracted.refs,
		};
	}

	removeFile(filePath: string): void {
		const normalized = normalizePath(filePath);
		this.deleteFileRows(normalized);
		this.vectorStore.removePath(normalized);
	}

	removeMissing(keepPaths: Iterable<string>): number {
		const keep = new Set([...keepPaths].map(normalizePath));
		let removed = 0;
		for (const filePath of this.listPaths()) {
			if (keep.has(filePath)) {
				continue;
			}
			this.deleteFileRows(filePath);
			removed++;
		}
		this.vectorStore.removeMissing(keep);
		return removed;
	}

	query(query: string, limit = 12): CodeIndexQueryResult {
		const text = query.trim();
		if (!text) {
			return { hits: [], fileCount: this.fileCount(), source: 'local', note: 'Empty query.' };
		}
		const perLane = Math.max(limit, 8);
		const pathHits = this.queryPaths(text, perLane);
		const symbolHits = this.querySymbols(text, perLane);
		const ftsHits = this.queryFts(text, perLane);
		const hashHits = queryLooksLikeQuestion(text) ? this.queryHash(text, perLane) : [];
		const graphHits = this.queryGraph(text, perLane);
		const refHits = this.queryRefs(text, perLane);
		const fused = this.applyRecency(
			reciprocalRankFusion([pathHits, symbolHits, ftsHits, hashHits, graphHits, refHits], limit),
		);
		const lanes = [
			pathHits.length ? 'path' : '',
			symbolHits.length ? 'symbol' : '',
			ftsHits.length ? 'fts' : '',
			hashHits.length ? 'hash' : '',
			graphHits.length ? 'graph' : '',
			refHits.length ? 'ref' : '',
			fused.length ? 'recency' : '',
		].filter(Boolean);
		return {
			hits: fused.slice(0, limit),
			fileCount: this.fileCount(),
			source: 'local',
			note: lanes.length > 0 ? `Search: ${lanes.join('+')}.` : 'Search: no index hits.',
		};
	}

	/** Async query including neural lane + parent/related expansion + recency. */
	async queryAsync(query: string, limit = 12): Promise<CodeIndexQueryResult> {
		const started = Date.now();
		const base = this.query(query, limit);
		const text = query.trim();
		if (!text) {
			return { ...base, latencyMs: Date.now() - started };
		}
		const perLane = Math.max(limit, 8);
		const neuralHits = await this.queryNeural(text, perLane);
		const seed = neuralHits.length > 0
			? reciprocalRankFusion([base.hits, neuralHits], limit)
			: base.hits;
		const withParents = this.expandParents(seed, Math.max(limit * 2, 16));
		const withRelated = this.expandRelated(withParents, Math.max(limit * 2, 16));
		const withRecency = this.applyRecency(withRelated);
		const reranked = rerankHits(text, withRecency, limit);
		const lanes = [
			base.note.replace(/^Search:\s*/, '').replace(/\.$/, ''),
			neuralHits.length ? 'neural' : '',
			withParents.some(hit => hit.lane === 'parent') ? 'parent' : '',
			withRelated.some(hit => hit.lane === 'related') ? 'related' : '',
			'recency',
			'rerank',
		].filter(Boolean);
		const note = lanes.length > 0
			? `Search: ${[...new Set(lanes.join('+').split('+').filter(Boolean))].join('+')}.`
			: 'Search: no index hits.';
		return {
			hits: reranked.slice(0, limit),
			fileCount: base.fileCount,
			source: 'local',
			note,
			latencyMs: Date.now() - started,
		};
	}

	/**
	 * Embed chunks for indexed files that still lack neural vectors.
	 * Safe to run idle after a build; does not re-read source from disk.
	 */
	async backfillNeural(limit = 40): Promise<number> {
		if (!this.embedder.enabled) {
			return 0;
		}
		let done = 0;
		for (const filePath of this.listPaths()) {
			if (done >= limit) {
				break;
			}
			const chunks = this.db.prepare(
				'SELECT symbol, start_line, text FROM chunks WHERE path = ? ORDER BY start_line',
			).all(filePath) as Array<{ symbol: string; start_line: number; text: string }>;
			if (chunks.length === 0) {
				continue;
			}
			if (this.vectorStore.countForPath(filePath) >= chunks.length) {
				continue;
			}
			const hash = this.getContentHash(filePath) || '';
			const result = await this.embedFileNeural(
				filePath,
				hash,
				chunks.map(chunk => ({
					symbol: chunk.symbol,
					startLine: chunk.start_line,
					text: chunk.text,
					vector: [],
				})),
			);
			if (result.count > 0) {
				done++;
			}
		}
		return done;
	}

	formatHits(hits: readonly CodeIndexHit[]): string {
		if (hits.length === 0) {
			return '';
		}
		return hits.map(hit => `${hit.path}:${hit.startLine}: [${hit.lane}] ${hit.symbol}\n${preview(hit.text)}`).join('\n\n');
	}

	private ensureMeta(): void {
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('schema_version', CODE_INDEX_SCHEMA_VERSION);
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('embedder', CODE_INDEX_EMBEDDER);
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('neural_embedder', this.embedder.id || CODE_INDEX_NEURAL_EMBEDDER);
		this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('vector_db', this.vectorStore.dbPath);
	}

	private async queryNeural(query: string, limit: number): Promise<CodeIndexHit[]> {
		if (!this.embedder.enabled || this.vectorStore.count() === 0) {
			return [];
		}
		const vectors = await this.embedder.embed([query]);
		const queryVector = vectors[0];
		if (!queryVector || queryVector.length !== this.embedder.dims) {
			return [];
		}
		return this.vectorStore.query(queryVector, limit, query).map(hit => ({
			path: hit.path,
			symbol: hit.symbol,
			startLine: hit.startLine,
			text: hit.text,
			lane: 'neural' as const,
			score: hit.score * 100,
		}));
	}

	private expandParents(hits: readonly CodeIndexHit[], limit: number): CodeIndexHit[] {
		const out = [...hits];
		const seen = new Set(hits.map(hit => `${hit.path}:${hit.startLine}:${hit.symbol}`));
		for (const hit of hits) {
			const parent = this.findParentSymbol(hit.path, hit.startLine);
			if (!parent || parent.name === hit.symbol) {
				continue;
			}
			const key = `${parent.path}:${parent.start_line}:${parent.name}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			const chunk = this.db.prepare(
				`SELECT text FROM chunks WHERE path = ? AND symbol = ? ORDER BY start_line LIMIT 1`,
			).get(parent.path, parent.name) as { text: string } | undefined;
			out.push({
				path: parent.path,
				symbol: parent.name,
				startLine: parent.start_line,
				text: chunk?.text || `${parent.kind} ${parent.name}`,
				lane: 'parent',
				score: hit.score * 0.9,
			});
			if (out.length >= limit * 2) {
				break;
			}
		}
		return out;
	}

	private expandRelated(hits: readonly CodeIndexHit[], limit: number, maxHops = 3): CodeIndexHit[] {
		const out = [...hits];
		const seen = new Set(hits.map(hit => hit.path));
		type QueueItem = { path: string; hop: number; score: number };
		const queue: QueueItem[] = hits.slice(0, 8).map(hit => ({ path: hit.path, hop: 0, score: hit.score }));
		while (queue.length > 0 && out.length < limit * 2) {
			const current = queue.shift();
			if (!current || current.hop >= maxHops) {
				continue;
			}
			const neighbors = this.importNeighbors(current.path, 8);
			for (const neighbor of neighbors) {
				if (seen.has(neighbor.path)) {
					continue;
				}
				seen.add(neighbor.path);
				const score = current.score * (0.75 ** (current.hop + 1));
				out.push({
					path: neighbor.path,
					symbol: neighbor.via,
					startLine: neighbor.startLine,
					text: neighbor.text,
					lane: current.hop === 0 ? 'related' : 'related',
					score,
				});
				queue.push({ path: neighbor.path, hop: current.hop + 1, score });
				if (out.length >= limit * 2) {
					return out;
				}
			}
		}
		return out;
	}

	private importNeighbors(filePath: string, limit: number): Array<{ path: string; via: string; startLine: number; text: string }> {
		const normalized = normalizePath(filePath);
		const rows = this.db.prepare(
			`SELECT path, imported, resolved, start_line FROM imports
			 WHERE path = ? OR resolved = ?
			 ORDER BY path, start_line LIMIT ?`,
		).all(normalized, normalized, limit * 2) as Array<{
			path: string;
			imported: string;
			resolved: string;
			start_line: number;
		}>;
		const out: Array<{ path: string; via: string; startLine: number; text: string }> = [];
		const seen = new Set<string>();
		for (const row of rows) {
			const target = row.path === normalized ? (row.resolved || '') : row.path;
			if (!target || target === normalized || seen.has(target)) {
				continue;
			}
			seen.add(target);
			out.push({
				path: target,
				via: row.imported,
				startLine: row.start_line,
				text: row.path === normalized
					? `imports ${row.imported}${row.resolved ? ` -> ${row.resolved}` : ''}`
					: `imported by ${row.path}`,
			});
			if (out.length >= limit) {
				break;
			}
		}
		return out;
	}

	private findParentSymbol(filePath: string, startLine: number): {
		path: string;
		name: string;
		kind: string;
		start_line: number;
		end_line: number;
	} | undefined {
		const rows = this.db.prepare(
			`SELECT path, name, kind, start_line, end_line FROM symbols
			 WHERE path = ? AND start_line <= ? AND end_line >= ?
			 ORDER BY (end_line - start_line) DESC, start_line ASC LIMIT 3`,
		).all(filePath, startLine, startLine) as Array<{
			path: string;
			name: string;
			kind: string;
			start_line: number;
			end_line: number;
		}>;
		return rows.find(row => row.end_line > row.start_line) ?? rows[0];
	}

	/** Boost recently modified files in ranking (mtime from files table). */
	private applyRecency(hits: readonly CodeIndexHit[]): CodeIndexHit[] {
		if (hits.length === 0) {
			return [];
		}
		const now = Date.now();
		const mtimes = new Map<string, number>();
		const scored = hits.map(hit => {
			let mtime = mtimes.get(hit.path);
			if (mtime === undefined) {
				const row = this.db.prepare('SELECT mtime_ms FROM files WHERE path = ?').get(hit.path) as
					| { mtime_ms: number }
					| undefined;
				mtime = row?.mtime_ms ?? 0;
				mtimes.set(hit.path, mtime);
			}
			const ageDays = mtime > 0 ? Math.max(0, (now - mtime) / 86_400_000) : 365;
			const boost = ageDays <= 1 ? 1.25 : ageDays <= 7 ? 1.12 : ageDays <= 30 ? 1.05 : 1;
			return { ...hit, score: hit.score * boost };
		});
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);
		return scored;
	}

	private replaceFile(extracted: ExtractedFile, mtimeMs: number): void {
		const tx = this.db.prepare('BEGIN IMMEDIATE');
		const commit = this.db.prepare('COMMIT');
		const rollback = this.db.prepare('ROLLBACK');
		tx.run();
		try {
			this.deleteFileRows(extracted.path);
			this.db.prepare(
				'INSERT INTO files(path, content_hash, mtime_ms, language, size) VALUES (?, ?, ?, ?, ?)',
			).run(extracted.path, extracted.contentHash, mtimeMs, extracted.language, extracted.size);
			const insertSymbol = this.db.prepare(
				'INSERT INTO symbols(path, name, kind, start_line, end_line) VALUES (?, ?, ?, ?, ?)',
			);
			for (const symbol of extracted.symbols) {
				insertSymbol.run(extracted.path, symbol.name, symbol.kind, symbol.startLine, symbol.endLine);
			}
			const insertChunk = this.db.prepare(
				'INSERT INTO chunks(path, symbol, start_line, text, hash_vec) VALUES (?, ?, ?, ?, ?)',
			);
			const insertFts = this.db.prepare(
				'INSERT INTO chunks_fts(rowid, text, symbol, path) VALUES (?, ?, ?, ?)',
			);
			for (const chunk of extracted.chunks) {
				const result = insertChunk.run(
					extracted.path,
					chunk.symbol,
					chunk.startLine,
					chunk.text,
					chunk.vector.length > 0 ? encodeVector(chunk.vector) : null,
				);
				const rowid = Number(result.lastInsertRowid);
				insertFts.run(rowid, expandForFts(chunk.symbol, chunk.text), splitCamel(chunk.symbol), extracted.path);
			}
			const insertImport = this.db.prepare(
				'INSERT INTO imports(path, imported, resolved, kind, start_line) VALUES (?, ?, ?, ?, ?)',
			);
			for (const item of extracted.imports ?? []) {
				insertImport.run(extracted.path, item.imported, item.resolved, item.kind, item.startLine);
			}
			const insertRef = this.db.prepare(
				'INSERT INTO refs(path, name, kind, start_line) VALUES (?, ?, ?, ?)',
			);
			for (const item of extracted.refs ?? []) {
				insertRef.run(extracted.path, item.name, item.kind, item.startLine);
			}
			commit.run();
		} catch (error) {
			rollback.run();
			throw error;
		}
	}

	private deleteFileRows(filePath: string): void {
		const ids = this.db.prepare('SELECT id FROM chunks WHERE path = ?').all(filePath) as Array<{ id: number }>;
		const deleteFts = this.db.prepare('DELETE FROM chunks_fts WHERE rowid = ?');
		for (const row of ids) {
			deleteFts.run(row.id);
		}
		this.db.prepare('DELETE FROM chunks WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM symbols WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM imports WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM refs WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM files WHERE path = ?').run(filePath);
	}

	private queryPaths(query: string, limit: number): CodeIndexHit[] {
		const needle = normalizePath(query).toLowerCase();
		const basename = needle.includes('/') ? needle.slice(needle.lastIndexOf('/') + 1) : needle;
		const rows = this.db.prepare('SELECT path FROM files').all() as Array<{ path: string }>;
		const scored: CodeIndexHit[] = [];
		for (const row of rows) {
			const lower = row.path.toLowerCase();
			const base = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
			let score = 0;
			if (lower === needle || base === basename) {
				score = 100;
			} else if (base.startsWith(basename) && basename.length >= 2) {
				score = 80;
			} else if (lower.includes(needle) && needle.length >= 2) {
				score = 50;
			} else if (base.includes(basename) && basename.length >= 3) {
				score = 40;
			}
			if (score <= 0) {
				continue;
			}
			scored.push({
				path: row.path,
				symbol: base,
				startLine: 1,
				text: row.path,
				lane: 'path',
				score,
			});
		}
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		return scored.slice(0, limit);
	}

	private querySymbols(query: string, limit: number): CodeIndexHit[] {
		const term = query.trim().replace(/[^A-Za-z0-9_]/g, '');
		if (term.length < 2) {
			return [];
		}
		const exact = this.db.prepare(
			`SELECT path, name, kind, start_line, end_line FROM symbols
			 WHERE name = ? COLLATE NOCASE
			 ORDER BY path, start_line LIMIT ?`,
		).all(term, limit) as Array<{ path: string; name: string; kind: string; start_line: number; end_line: number }>;
		const prefix = this.db.prepare(
			`SELECT path, name, kind, start_line, end_line FROM symbols
			 WHERE name LIKE ? COLLATE NOCASE AND name != ?
			 ORDER BY length(name), path, start_line LIMIT ?`,
		).all(`${term}%`, term, limit) as Array<{ path: string; name: string; kind: string; start_line: number; end_line: number }>;
		const hits: CodeIndexHit[] = [];
		for (const row of exact) {
			hits.push({
				path: row.path,
				symbol: row.name,
				startLine: row.start_line,
				text: `${row.kind} ${row.name}`,
				lane: 'symbol',
				score: 100,
			});
		}
		for (const row of prefix) {
			hits.push({
				path: row.path,
				symbol: row.name,
				startLine: row.start_line,
				text: `${row.kind} ${row.name}`,
				lane: 'symbol',
				score: 70,
			});
		}
		return hits.slice(0, limit);
	}

	private queryFts(query: string, limit: number): CodeIndexHit[] {
		const match = toFtsMatch(query);
		if (!match) {
			return [];
		}
		try {
			const rows = this.db.prepare(
				`SELECT c.path AS path, c.symbol AS symbol, c.start_line AS start_line, c.text AS text,
				        bm25(chunks_fts) AS rank
				 FROM chunks_fts
				 JOIN chunks c ON c.id = chunks_fts.rowid
				 WHERE chunks_fts MATCH ?
				 ORDER BY rank
				 LIMIT ?`,
			).all(match, limit) as Array<{ path: string; symbol: string; start_line: number; text: string; rank: number }>;
			return rows.map(row => ({
				path: row.path,
				symbol: row.symbol,
				startLine: row.start_line,
				text: row.text,
				lane: 'fts' as const,
				score: typeof row.rank === 'number' ? -row.rank : 0,
			}));
		} catch {
			return [];
		}
	}

	private queryHash(query: string, limit: number): CodeIndexHit[] {
		const rows = this.db.prepare(
			'SELECT path, symbol, start_line, text, hash_vec FROM chunks WHERE hash_vec IS NOT NULL',
		).all() as Array<{ path: string; symbol: string; start_line: number; text: string; hash_vec: string }>;
		const chunks: SearchChunk[] = [];
		for (const row of rows) {
			const vector = decodeVector(row.hash_vec);
			if (!vector) {
				continue;
			}
			chunks.push({
				path: row.path,
				symbol: row.symbol,
				startLine: row.start_line,
				text: row.text,
				vector,
			});
		}
		return rankChunks(query, chunks, limit).map((chunk, index) => ({
			path: chunk.path,
			symbol: chunk.symbol,
			startLine: chunk.startLine,
			text: chunk.text,
			lane: 'hash' as const,
			score: 100 - index,
		}));
	}

	private queryGraph(query: string, limit: number): CodeIndexHit[] {
		const needle = normalizePath(query);
		const term = needle.includes('/') ? needle : needle.replace(/[^A-Za-z0-9_./-]/g, '');
		if (term.length < 2) {
			return [];
		}
		const hits: CodeIndexHit[] = [];
		const asPath = this.db.prepare(
			`SELECT path, imported, resolved, start_line FROM imports
			 WHERE path = ? OR resolved = ? OR imported = ? OR resolved LIKE ? OR imported LIKE ?
			 ORDER BY path, start_line LIMIT ?`,
		).all(term, term, term, `%${term}%`, `%${term}%`, limit) as Array<{
			path: string;
			imported: string;
			resolved: string;
			start_line: number;
		}>;
		for (const row of asPath) {
			const target = row.resolved || row.imported;
			hits.push({
				path: row.path,
				symbol: target,
				startLine: row.start_line,
				text: `import ${row.imported}${row.resolved ? ` -> ${row.resolved}` : ''}`,
				lane: 'graph',
				score: row.resolved === term || row.path === term ? 95 : 60,
			});
			if (row.resolved) {
				hits.push({
					path: row.resolved,
					symbol: row.path,
					startLine: 1,
					text: `imported by ${row.path}`,
					lane: 'graph',
					score: 80,
				});
			}
		}
		return hits.slice(0, limit);
	}

	private queryRefs(query: string, limit: number): CodeIndexHit[] {
		const term = query.trim().replace(/[^A-Za-z0-9_]/g, '');
		if (term.length < 2) {
			return [];
		}
		const defs = this.db.prepare(
			`SELECT path, name, kind, start_line FROM symbols
			 WHERE name = ? COLLATE NOCASE
			 ORDER BY path, start_line LIMIT ?`,
		).all(term, limit) as Array<{ path: string; name: string; kind: string; start_line: number }>;
		const refs = this.db.prepare(
			`SELECT path, name, kind, start_line FROM refs
			 WHERE name = ? COLLATE NOCASE
			 ORDER BY path, start_line LIMIT ?`,
		).all(term, limit) as Array<{ path: string; name: string; kind: string; start_line: number }>;
		const hits: CodeIndexHit[] = [];
		for (const row of defs) {
			hits.push({
				path: row.path,
				symbol: row.name,
				startLine: row.start_line,
				text: `def ${row.kind} ${row.name}`,
				lane: 'ref',
				score: 100,
			});
		}
		for (const row of refs) {
			hits.push({
				path: row.path,
				symbol: row.name,
				startLine: row.start_line,
				text: `ref ${row.name}`,
				lane: 'ref',
				score: 70,
			});
		}
		return hits.slice(0, limit);
	}
}

export function reciprocalRankFusion(lanes: readonly CodeIndexHit[][], limit: number, k = 60): CodeIndexHit[] {
	const scores = new Map<string, { hit: CodeIndexHit; score: number }>();
	for (const lane of lanes) {
		lane.forEach((hit, index) => {
			const key = `${hit.path}:${hit.startLine}:${hit.symbol}`;
			const add = 1 / (k + index + 1);
			const existing = scores.get(key);
			if (!existing) {
				scores.set(key, { hit, score: add });
				return;
			}
			existing.score += add;
			if (hit.text.length > existing.hit.text.length) {
				existing.hit = { ...hit, lane: existing.hit.lane };
			}
		});
	}
	return [...scores.values()]
		.sort((a, b) => b.score - a.score || a.hit.path.localeCompare(b.hit.path) || a.hit.startLine - b.hit.startLine)
		.slice(0, limit)
		.map(item => ({ ...item.hit, score: item.score }));
}

export function codeIndexDbPath(workspaceRoot: string): string {
	return path.join(workspaceRoot, '.teenva', CODE_INDEX_DIR, CODE_INDEX_DB_NAME);
}

function loadWorkspaceAliases(workspaceRoot: string, knownPaths?: ReadonlySet<string>): AliasResolver {
	const resolver = emptyAliasResolver();
	for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json']) {
		try {
			const content = readFileSync(path.join(workspaceRoot, name), 'utf8');
			const parsed = parseTsconfigPaths(content, '.');
			resolver.baseUrl = parsed.baseUrl || resolver.baseUrl;
			resolver.aliases.push(...parsed.aliases);
		} catch {
			// optional
		}
	}
	resolver.pythonRoots = inferPythonRoots(knownPaths ?? new Set());
	return resolver;
}

function normalizePath(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function preview(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length <= 240) {
		return trimmed;
	}
	return `${trimmed.slice(0, 240)}…`;
}

function toFtsMatch(query: string): string | undefined {
	const terms = splitCamel(query)
		.toLowerCase()
		.split(/[^a-z0-9_]+/)
		.map(term => term.trim())
		.filter(term => term.length >= 2)
		.slice(0, 8);
	if (terms.length === 0) {
		return undefined;
	}
	return terms.map(term => `"${term.replace(/"/g, '')}"`).join(' ');
}

function splitCamel(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_./-]+/g, ' ');
}

function expandForFts(symbol: string, text: string): string {
	return `${text}\n${splitCamel(symbol)}`;
}
