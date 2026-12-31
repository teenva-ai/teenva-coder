import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { queryLooksLikeQuestion, rankChunks, type SearchChunk } from '../search-index.ts';
import {
	CODE_INDEX_DDL,
	CODE_INDEX_DB_NAME,
	CODE_INDEX_EMBEDDER,
	CODE_INDEX_NEURAL_EMBEDDER,
	CODE_INDEX_SCHEMA_VERSION,
	symbolMigrationStatements,
} from './schema.ts';
import { generatedReason } from './generated.ts';
import { UNRESOLVED_MOUNT } from './endpoints.ts';
import { CodeIntel } from './intel-queries.ts';
import { packageIdentity } from './manifests.ts';
import type { ExtractedColumn, ExtractedEndpoint, ExtractedPackage } from './types.ts';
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
import { workspaceIndexDir } from '../workspace-state.ts';
import { createEmbedder, type Embedder } from './embeddings.ts';
import {
	emptyAliasResolver,
	inferPythonRoots,
	parseTsconfigPaths,
	resolveWithAliases,
	workspacePackageAliases,
	type AliasResolver,
} from './resolve-aliases.ts';
import { rerankHits } from './rerank.ts';
import {
	collapseHits,
	demoteDefinitions,
	demoteRelated,
	keepTail,
	pathPinEnabled,
	pinExactPaths,
	tailKeepEnabled,
	usageOrderEnabled,
	type UsageRole,
} from './collapse.ts';
import { collectStructuralRelated, composeParentBody, symbolNeighbors } from './expand.ts';
import { VectorStore } from './vector-store.ts';
import {
	classifyQuery,
	resolveLaneWeights,
	type ClassifiedQuery,
	type LaneWeightOverrides,
	type LaneWeights,
	type QueryClass,
} from './query-class.ts';

export interface CodeIndexHit {
	path: string;
	symbol: string;
	startLine: number;
	text: string;
	lane: 'path' | 'symbol' | 'fts' | 'hash' | 'graph' | 'ref' | 'neural' | 'parent' | 'related';
	score: number;
	/** Last line of the span this hit covers, when known. Lets the pipeline merge overlapping spans and fetch the whole body. */
	endLine?: number;
	/** Why this hit is here when it was not matched directly (for example `imports src/a.ts`, `test of src/a.ts`). */
	reason?: string;
}

/** The kinds of query the pipeline tells apart. Shared with the backend classifier; see the fixture `test/fixtures/query-classes.json`. */
export type { QueryClass };

/** Per-call hints from the host. All optional; omitting them gives the same results as before. */
export interface CodeIndexQueryOptions {
	/** Workspace-relative paths the user has open or edited this session. Boosted in ranking. */
	activePaths?: readonly string[];
	/** Override the per-class RRF lane weights (see `LANE_WEIGHTS`). A weight of 0 skips the lane. */
	laneWeights?: LaneWeightOverrides;
}

export interface CodeIndexQueryResult {
	hits: CodeIndexHit[];
	fileCount: number;
	source: 'local' | 'remote';
	note: string;
	/** Wall time for this query path in milliseconds when measured. */
	latencyMs?: number;
	/** The class the query was sorted into, which decided the lane weights. */
	queryClass?: QueryClass;
	/** True when the local neural lane returned hits. */
	neuralUsed?: boolean;
}

export interface CodeIndexOpenOptions {
	/** Leave neural embedding to the background queue. */
	deferNeural?: boolean;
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
	packages?: ExtractedPackage[];
	endpoints?: ExtractedEndpoint[];
	dbColumns?: ExtractedColumn[];
	/** Set when the file was not indexed on purpose (generated, minified, too large). Its old rows are removed. */
	skipped?: string;
	/** Neural vectors written for this file (0 when embedder offline). */
	neuralCount?: number;
	neuralVectors?: CodeIndexNeuralVector[];
}

type SqlDatabase = DatabaseSync;

/** Boost for a file the user has open or edited this session. Larger than the biggest mtime boost (1.25). */
const ACTIVE_PATH_BOOST = 1.4;

export class CodeIndexStore {
	readonly dbPath: string;
	readonly vectorStore: VectorStore;
	private readonly db: SqlDatabase;
	private embedder: Embedder;
	private aliases: AliasResolver;
	private readonly workspaceRoot?: string;
	/** Intelligence queries: outline, definitions, impact, architecture, endpoints, schema, packages, env use. */
	readonly intel: CodeIntel;
	private modifiedPaths = new Set<string>();
	private modifiedNeighbors = new Set<string>();
	private deferNeural = false;

	constructor(dbPath: string, vectorStore?: VectorStore, embedder?: Embedder, workspaceRoot?: string, options?: CodeIndexOpenOptions) {
		this.dbPath = dbPath;
		this.workspaceRoot = workspaceRoot;
		mkdirSync(path.dirname(dbPath), { recursive: true });
		this.db = new DatabaseSync(dbPath);
		this.db.exec(CODE_INDEX_DDL);
		this.migrate();
		this.intel = new CodeIntel(this.db);
		this.embedder = embedder ?? createEmbedder();
		this.vectorStore = vectorStore ?? new VectorStore(
			path.join(path.dirname(dbPath), 'vectors.sqlite'),
			this.embedder.dims,
			this.embedder.id || CODE_INDEX_NEURAL_EMBEDDER,
		);
		this.aliases = workspaceRoot ? loadWorkspaceAliases(workspaceRoot, new Set(this.listPaths())) : emptyAliasResolver();
		this.deferNeural = options?.deferNeural === true;
		this.ensureMeta();
		this.db.exec(`CREATE TABLE IF NOT EXISTS neural_skip (
			path TEXT PRIMARY KEY NOT NULL,
			reason TEXT NOT NULL
		)`);
	}

	embedderReady(): boolean {
		return this.embedder.ready ? this.embedder.ready() : this.embedder.enabled;
	}

	markNeuralSkipped(filePath: string, reason: string): void {
		this.db.prepare('INSERT OR REPLACE INTO neural_skip(path, reason) VALUES (?, ?)').run(normalizePath(filePath), reason);
	}

	/** Bring a schema 3 database up to date. The CREATE statements are additive; the new symbol columns need ALTER TABLE. */
	private migrate(): void {
		const columns = (this.db.prepare('PRAGMA table_info(symbols)').all() as Array<{ name: string }>).map(row => row.name);
		for (const statement of symbolMigrationStatements(columns)) {
			this.db.exec(statement);
		}
		this.db.exec('CREATE INDEX IF NOT EXISTS symbols_parent ON symbols(parent)');
		// Rows written by an older schema lack the new columns and tables. A blank hash makes the next
		// build re-extract each file instead of skipping it as unchanged.
		const stored = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
		if (stored && stored.value !== CODE_INDEX_SCHEMA_VERSION) {
			this.db.exec("UPDATE files SET content_hash = ''");
		}
	}

	/** Rebuild the upsert payload of an already indexed file from the database, including stored neural vectors. */
	exportFile(filePath: string): CodeIndexUpsertResult | undefined {
		const normalized = normalizePath(filePath);
		const file = this.db.prepare('SELECT content_hash FROM files WHERE path = ?').get(normalized) as { content_hash: string } | undefined;
		if (!file || !file.content_hash) {
			return undefined;
		}
		const rows = <T>(sql: string): T[] => this.db.prepare(sql).all(normalized) as T[];
		return {
			path: normalized,
			contentHash: file.content_hash,
			changed: true,
			symbols: rows<{ name: string; kind: string; start_line: number; end_line: number; parent: string; signature: string; doc: string; exported: number }>(
				'SELECT name, kind, start_line, end_line, parent, signature, doc, exported FROM symbols WHERE path = ? ORDER BY id',
			).map(row => ({
				name: row.name,
				kind: row.kind,
				startLine: row.start_line,
				endLine: row.end_line,
				parent: row.parent,
				signature: row.signature,
				doc: row.doc,
				exported: row.exported === 1,
			})),
			chunks: rows<{ symbol: string; start_line: number; text: string; hash_vec: string | null }>(
				'SELECT symbol, start_line, text, hash_vec FROM chunks WHERE path = ? ORDER BY id',
			).map(row => ({ symbol: row.symbol, startLine: row.start_line, text: row.text, vector: decodeVector(row.hash_vec) ?? [] })),
			neuralVectors: this.vectorStore.vectorsForPath(normalized),
			imports: rows<{ imported: string; resolved: string; kind: string; start_line: number }>(
				'SELECT imported, resolved, kind, start_line FROM imports WHERE path = ? ORDER BY id',
			).map(row => ({ imported: row.imported, resolved: row.resolved, kind: row.kind, startLine: row.start_line })),
			refs: rows<{ name: string; kind: string; start_line: number }>(
				'SELECT name, kind, start_line FROM refs WHERE path = ? ORDER BY id',
			).map(row => ({ name: row.name, kind: row.kind, startLine: row.start_line })),
			packages: rows<{ name: string; version: string; kind: string; ecosystem: string }>(
				'SELECT name, version, kind, ecosystem FROM packages WHERE path = ? ORDER BY id',
			),
			endpoints: rows<{ method: string; route: string; handler: string; handler_line: number; request_model: string; response_model: string; start_line: number }>(
				'SELECT method, route, handler, handler_line, request_model, response_model, start_line FROM endpoints WHERE path = ? ORDER BY id',
			).map(row => ({ method: row.method, route: row.route, handler: row.handler, handlerLine: row.handler_line, requestModel: row.request_model, responseModel: row.response_model, startLine: row.start_line })),
			dbColumns: rows<{ table_name: string; column_name: string; col_type: string; nullable: number; primary_key: number; ref_table: string; ref_column: string; start_line: number }>(
				'SELECT table_name, column_name, col_type, nullable, primary_key, ref_table, ref_column, start_line FROM db_columns WHERE path = ? ORDER BY id',
			).map(row => ({ table: row.table_name, column: row.column_name, type: row.col_type, nullable: row.nullable === 1, primaryKey: row.primary_key === 1, refTable: row.ref_table, refColumn: row.ref_column, startLine: row.start_line })),
		};
	}

	/** Content hashes of every indexed file, for diffing against the backend mirror. */
	fileHashes(): Map<string, string> {
		const out = new Map<string, string>();
		for (const row of this.db.prepare("SELECT path, content_hash FROM files WHERE content_hash <> ''").all() as Array<{ path: string; content_hash: string }>) {
			out.set(row.path, row.content_hash);
		}
		return out;
	}

	/**
	 * Files changed in the working tree. Their hits, and the hits of the files they import or that import them,
	 * rank higher, because what is being edited right now is usually what the question is about.
	 */
	setModifiedPaths(paths: Iterable<string>): void {
		this.modifiedPaths = new Set([...paths].map(normalizePath));
		const neighbors = new Set<string>();
		for (const modified of this.modifiedPaths) {
			for (const neighbor of this.importNeighbors(modified, 12)) {
				if (!this.modifiedPaths.has(neighbor.path)) {
					neighbors.add(neighbor.path);
				}
			}
		}
		this.modifiedNeighbors = neighbors;
	}

	static openWorkspace(workspaceRoot: string, embedder?: Embedder, options?: CodeIndexOpenOptions): CodeIndexStore {
		const dbPath = path.join(workspaceIndexDir(workspaceRoot), CODE_INDEX_DB_NAME);
		const embed = embedder ?? createEmbedder();
		const vectors = VectorStore.openWorkspace(workspaceRoot, embed.dims, embed.id || CODE_INDEX_NEURAL_EMBEDDER);
		return new CodeIndexStore(dbPath, vectors, embed, workspaceRoot, options);
	}

	setEmbedder(embedder: Embedder): void {
		this.embedder = embedder;
	}

	setAliases(aliases: AliasResolver): void {
		this.aliases = aliases;
	}

	/** Reload tsconfig paths, workspace packages and Python roots. Pass the file list when the index is still empty. */
	refreshAliases(knownPaths?: Iterable<string>): void {
		if (this.workspaceRoot) {
			this.aliases = loadWorkspaceAliases(this.workspaceRoot, knownPaths ? new Set([...knownPaths].map(normalizePath)) : this.pathSet());
		}
	}

	/**
	 * Re-resolve imports whose target did not exist when they were extracted, or no longer exists: a file was
	 * created, moved or deleted somewhere else. Reads only the database. Returns the files whose import rows changed.
	 */
	reresolveImports(): string[] {
		const known = this.pathSet();
		const rows = this.db.prepare(
			`SELECT id, path, imported, resolved FROM imports
			 WHERE kind <> 'external' AND (resolved = '' OR resolved NOT IN (SELECT path FROM files)) LIMIT 20000`,
		).all() as Array<{ id: number; path: string; imported: string; resolved: string }>;
		const update = this.db.prepare('UPDATE imports SET resolved = ? WHERE id = ?');
		const changed = new Set<string>();
		for (const row of rows) {
			const next = resolveWithAliases(row.path, row.imported, known, this.aliases);
			const target = next && known.has(next) ? next : '';
			if (target !== row.resolved) {
				update.run(target, row.id);
				changed.add(row.path);
			}
		}
		// Router mounts whose file was not indexed when the mounting file was extracted.
		const mounts = this.db.prepare(
			`SELECT id, path, handler FROM endpoints WHERE method = 'MOUNT' AND handler LIKE '${UNRESOLVED_MOUNT}%'`,
		).all() as Array<{ id: number; path: string; handler: string }>;
		const updateMount = this.db.prepare('UPDATE endpoints SET handler = ? WHERE id = ?');
		for (const mount of mounts) {
			for (const specifier of mount.handler.slice(UNRESOLVED_MOUNT.length).split('|')) {
				const next = resolveWithAliases(mount.path, specifier, known, this.aliases);
				if (next && known.has(next)) {
					updateMount.run(next, mount.id);
					changed.add(mount.path);
					break;
				}
			}
		}
		return [...changed];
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
		const generated = this.skipGenerated(filePath, content);
		if (generated) {
			return generated;
		}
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
		const generated = this.skipGenerated(filePath, content);
		if (generated) {
			return generated;
		}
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
		if (result.changed && !this.deferNeural && this.embedderReady()) {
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
			if (!this.embedderReady()) {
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

	/** Generated, minified and oversized files are not indexed. Rows from an earlier version of the file are dropped. */
	private skipGenerated(filePath: string, content: string): CodeIndexUpsertResult | undefined {
		const reason = generatedReason(filePath, content);
		if (!reason) {
			return undefined;
		}
		const normalized = normalizePath(filePath);
		if (this.getContentHash(normalized) !== undefined) {
			this.removeFile(normalized);
		}
		return { path: normalized, contentHash: '', changed: false, symbols: [], chunks: [], imports: [], refs: [], skipped: reason };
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

	/** One-hop import neighbors for a path or symbol query, then base types, subtypes, callers and callees of a symbol query. */
	relatedFiles(query: string, limit = 12): CodeIndexHit[] {
		const graph = this.queryGraph(query, limit);
		const name = query.trim();
		if (graph.length >= limit || !/^[A-Za-z_$][\w$]*$/.test(name)) {
			return graph;
		}
		const seen = new Set(graph.map(hit => `${hit.path}:${hit.startLine}:${hit.symbol}`));
		const extra = symbolNeighbors(this.db, this.intel, name, limit - graph.length)
			.filter(hit => !seen.has(`${hit.path}:${hit.startLine}:${hit.symbol}`));
		return [...graph, ...extra].slice(0, limit);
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
				packages: extracted.packages,
				endpoints: extracted.endpoints,
				dbColumns: extracted.dbColumns,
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
			packages: extracted.packages,
			endpoints: extracted.endpoints,
			dbColumns: extracted.dbColumns,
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

	/**
	 * Synchronous query. Stage order: classify the query (identifier, path, error, usage, concept), run every lane whose
	 * class weight is above 0 (path, symbol, fts, hash, graph, ref), fuse them with weighted RRF, apply the recency and
	 * active-file boosts.
	 */
	query(query: string, limit = 12, options?: CodeIndexQueryOptions): CodeIndexQueryResult {
		const text = query.trim();
		if (!text) {
			return { hits: [], fileCount: this.fileCount(), source: 'local', note: 'Empty query.' };
		}
		const lexical = this.lexicalSearch(text, limit, options);
		const fused = this.orderForQuery(this.applyRecency(lexical.fused, options), text, lexical.classified);
		const lanes = [...lexical.lanes, fused.length ? 'recency' : ''].filter(Boolean);
		return {
			hits: fused.slice(0, limit),
			fileCount: this.fileCount(),
			source: 'local',
			note: lanes.length > 0
				? `Search: ${lanes.join('+')}. Query: ${lexical.classified.class}.`
				: `Search: no index hits. Query: ${lexical.classified.class}.`,
			queryClass: lexical.classified.class,
		};
	}

	/**
	 * Async query. Stage order:
	 *  1. classify the query and run the lexical lanes (`lexicalSearch`, weighted RRF, no recency yet);
	 *  2. neural lane (skipped when the embedder is off or the class weight is 0) fused with step 1 at the class weight;
	 *  3. expandParents, then expandRelated;
	 *  4. recency + active-file boost (applied once);
	 *  5. local heuristic rerank, then `demoteRelated` (neighbours rank after the first `limit` retrieved hits), then collapse
	 *     (merge overlapping spans, cap hits per file);
	 *  6. tail guarantee (`keepTail`: files an equal-weight lexical + neural fusion ranks in the top `limit` keep a slot in
	 *     ranks 6 to `limit`), usage ordering (definition after the call sites) and the exact-path pin (`orderForQuery`).
	 */
	async queryAsync(query: string, limit = 12, options?: CodeIndexQueryOptions): Promise<CodeIndexQueryResult> {
		const started = Date.now();
		const text = query.trim();
		if (!text) {
			return { hits: [], fileCount: this.fileCount(), source: 'local', note: 'Empty query.', latencyMs: Date.now() - started };
		}
		const perLane = Math.max(limit, 8);
		// Stage 1: classification + lexical lanes.
		const lexical = this.lexicalSearch(text, Math.max(limit * 2, 16), options);
		const weights = lexical.weights;
		// Stage 2: neural lane, when available.
		const neuralHits = weights.neural > 0 ? await this.queryNeural(text, perLane) : [];
		const seed = neuralHits.length > 0
			? reciprocalRankFusion([lexical.fused, neuralHits], Math.max(limit * 2, 16), 60, [1, weights.neural])
			: lexical.fused;
		const neuralUsed = neuralHits.length > 0;
		// Stage 3: parent and related expansion.
		const withParents = this.expandParents(seed, Math.max(limit * 2, 16));
		const withRelated = this.expandRelated(withParents, Math.max(limit * 2, 16));
		// Stage 4: recency + session boost.
		const withRecency = this.applyRecency(withRelated, options);
		// Stage 5: local rerank over a wider pool, then merge overlapping spans and cap hits per file.
		// Neighbours go after the retrieved hits (after the rerank, whose overlap bonus could lift them again).
		const collapsed = collapseHits(demoteRelated(rerankHits(text, withRecency, limit * 3), limit), { perFileCap: 3, maxHits: limit });
		// Stage 6: tail guarantee, usage ordering, exact-path pin.
		const balanced = neuralHits.length > 0 && tailKeepEnabled() && weights.neural !== 1
			? reciprocalRankFusion([lexical.fused, neuralHits], Math.max(limit * 2, 16))
			: [];
		const reranked = this.orderForQuery(keepTail(collapsed, balanced, limit), text, lexical.classified);
		const lanes = [
			...lexical.lanes,
			neuralHits.length ? 'neural' : '',
			withParents.some(hit => hit.lane === 'parent') ? 'parent' : '',
			withRelated.some(hit => hit.lane === 'related') ? 'related' : '',
			'recency',
			'rerank',
		].filter(Boolean);
		const note = `Search: ${[...new Set(lanes)].join('+')}. Query: ${lexical.classified.class}.`;
		return {
			hits: reranked.slice(0, limit),
			fileCount: this.fileCount(),
			source: 'local',
			note,
			latencyMs: Date.now() - started,
			queryClass: lexical.classified.class,
			neuralUsed,
		};
	}

	/** Classify, run the lexical lanes with non-zero weight and fuse them. No recency, no neural, no expansion. */
	private lexicalSearch(
		text: string,
		limit: number,
		options?: CodeIndexQueryOptions,
	): { classified: ClassifiedQuery; weights: LaneWeights; fused: CodeIndexHit[]; lanes: string[] } {
		const classified = classifyQuery(text);
		const weights = resolveLaneWeights(classified.class, options?.laneWeights);
		const perLane = Math.max(limit, 8);
		const run = (weight: number, fn: () => CodeIndexHit[]): CodeIndexHit[] => (weight > 0 ? fn() : []);
		const pathHits = run(weights.path, () => this.queryPaths(text, perLane, classified));
		const symbolHits = run(weights.symbol, () => this.querySymbols(text, perLane, classified));
		const ftsHits = run(weights.fts, () => this.queryFts(text, perLane, classified));
		const hashHits = run(weights.hash, () =>
			queryLooksLikeQuestion(text) || classified.class === 'concept' ? this.queryHash(text, perLane) : []);
		const graphHits = run(weights.graph, () => this.queryGraph(text, perLane, classified));
		const refHits = run(weights.ref, () => this.queryRefs(text, perLane, classified));
		const fused = reciprocalRankFusion(
			[pathHits, symbolHits, ftsHits, hashHits, graphHits, refHits],
			limit,
			60,
			[weights.path, weights.symbol, weights.fts, weights.hash, weights.graph, weights.ref],
		);
		const lanes = [
			pathHits.length ? 'path' : '',
			symbolHits.length ? 'symbol' : '',
			ftsHits.length ? 'fts' : '',
			hashHits.length ? 'hash' : '',
			graphHits.length ? 'graph' : '',
			refHits.length ? 'ref' : '',
		].filter(Boolean);
		return { classified, weights, fused, lanes };
	}

	/**
	 * Embed chunks for indexed files that still lack neural vectors.
	 * Safe to run idle after a build; does not re-read source from disk.
	 */
	async backfillNeural(limit = 40, onlyPath?: string): Promise<number> {
		if (!this.embedder.enabled || !this.embedderReady()) {
			return 0;
		}
		let done = 0;
		for (const filePath of onlyPath ? [normalizePath(onlyPath)] : this.listPaths()) {
			if (done >= limit) {
				break;
			}
			if (this.db.prepare('SELECT 1 FROM neural_skip WHERE path = ?').get(filePath)) {
				continue;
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
			const merged = mergeNeuralChunks(chunks.map(chunk => ({
				symbol: chunk.symbol,
				startLine: chunk.start_line,
				text: chunk.text,
				vector: [] as number[],
			})));
			const result = await this.embedFileNeural(filePath, hash, merged);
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

	async queryVector(query: string, timeoutMs = this.embedder.queryTimeoutMs): Promise<number[] | undefined> {
		if (!this.embedder.enabled || !this.embedderReady()) {
			return undefined;
		}
		const pending = this.embedder.embedQuery
			? this.embedder.embedQuery([query])
			: this.embedder.embed([query]);
		const vectors = timeoutMs && timeoutMs > 0
			? await Promise.race([
				pending,
				new Promise<number[][]>(resolve => setTimeout(() => resolve([]), timeoutMs)),
			])
			: await pending;
		const queryVector = vectors[0];
		return queryVector && queryVector.length === this.embedder.dims ? queryVector : undefined;
	}

	private async queryNeural(query: string, limit: number): Promise<CodeIndexHit[]> {
		if (!this.embedder.enabled || !this.embedderReady() || this.vectorStore.count() === 0) {
			return [];
		}
		// Queries carry the model's query instruction; stored document vectors never do (see embeddings.ts).
		const queryVector = await this.queryVector(query);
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

	/**
	 * Adds the enclosing symbol of each hit as a `parent` hit with its whole body (see `composeParentBody`: a bounded
	 * view when the parent is large), and fills `endLine` on every hit so later stages can merge overlapping spans.
	 */
	private expandParents(hits: readonly CodeIndexHit[], limit: number): CodeIndexHit[] {
		const spanned = hits.map(hit => this.withSpan(hit));
		const out = [...spanned];
		const seen = new Set(spanned.map(hit => `${hit.path}:${hit.startLine}:${hit.symbol}`));
		const sources = new Map<string, string[] | undefined>();
		for (const hit of spanned) {
			if (hit.lane === 'path' || hit.lane === 'graph' || hit.lane === 'related') {
				continue;
			}
			const hitEnd = hit.endLine ?? hit.startLine;
			const parent = this.findParentSymbol(hit.path, hit.startLine, hit.symbol, hitEnd);
			if (!parent || parent.name === hit.symbol) {
				continue;
			}
			const key = `${parent.path}:${parent.start_line}:${parent.name}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			const chunk = this.db.prepare(
				`SELECT text FROM chunks WHERE path = ? AND symbol = ? AND start_line = ? LIMIT 1`,
			).get(parent.path, parent.name, parent.start_line) as { text: string } | undefined;
			let sourceLines = sources.get(parent.path);
			if (!sources.has(parent.path)) {
				sourceLines = this.readSourceLines(parent.path);
				sources.set(parent.path, sourceLines);
			}
			// A source file that changed since indexing no longer lines up with the symbol rows; then the stored chunk is used.
			const fresh = sourceLines && (sourceLines[parent.start_line - 1] ?? '').includes(parent.name) ? sourceLines : undefined;
			const body = composeParentBody({
				parent: { name: parent.name, kind: parent.kind, startLine: parent.start_line, endLine: parent.end_line, signature: parent.signature },
				child: { startLine: hit.startLine, endLine: hitEnd, text: hit.text },
				sourceLines: fresh,
				fallbackText: chunk?.text,
				siblings: this.memberSignatures(parent.path, parent.start_line, parent.end_line),
			});
			out.push({
				path: parent.path,
				symbol: parent.name,
				startLine: parent.start_line,
				endLine: parent.end_line,
				text: body.text || `${parent.kind} ${parent.name}`,
				lane: 'parent',
				score: hit.score * 0.9,
				reason: `parent of ${hit.symbol}`,
			});
			if (out.length >= limit * 2) {
				break;
			}
		}
		return out;
	}

	/** The hit with `endLine` set from its symbol range or chunk size when it did not carry one. */
	private withSpan(hit: CodeIndexHit): CodeIndexHit {
		if (typeof hit.endLine === 'number' && hit.endLine >= hit.startLine) {
			return hit;
		}
		let end = hit.startLine;
		const symbol = this.db.prepare('SELECT end_line FROM symbols WHERE path = ? AND start_line = ? AND name = ? LIMIT 1')
			.get(hit.path, hit.startLine, hit.symbol) as { end_line: number } | undefined;
		if (symbol && symbol.end_line > end) {
			end = symbol.end_line;
		}
		const chunk = this.db.prepare('SELECT text FROM chunks WHERE path = ? AND start_line = ? AND symbol = ? LIMIT 1')
			.get(hit.path, hit.startLine, hit.symbol) as { text: string } | undefined;
		if (chunk) {
			end = Math.max(end, hit.startLine + chunk.text.replace(/\n+$/, '').split('\n').length - 1);
		}
		return end > hit.startLine ? { ...hit, endLine: end } : hit;
	}

	/** Lines of an indexed file from disk, when the store was opened on a workspace. Undefined when unreadable or large. */
	private readSourceLines(filePath: string): string[] | undefined {
		if (!this.workspaceRoot) {
			return undefined;
		}
		try {
			const root = path.resolve(this.workspaceRoot);
			const full = path.resolve(root, filePath);
			if (full !== root && !full.startsWith(root + path.sep)) {
				return undefined;
			}
			const raw = readFileSync(full, 'utf8');
			return raw.length > 1_500_000 ? undefined : raw.split(/\r?\n/);
		} catch {
			return undefined;
		}
	}

	/** Direct members (methods, nested types) of a symbol's span, in source order. */
	private memberSignatures(filePath: string, startLine: number, endLine: number): Array<{ name: string; kind: string; startLine: number; signature: string }> {
		const rows = this.db.prepare(
			`SELECT name, kind, start_line, end_line, signature FROM symbols
			 WHERE path = ? AND start_line > ? AND start_line <= ? AND kind NOT IN ('component-ref','env-key','relation','table','endpoint')
			 ORDER BY start_line, end_line DESC LIMIT 80`,
		).all(filePath, startLine, endLine) as Array<{ name: string; kind: string; start_line: number; end_line: number; signature: string }>;
		const members: Array<{ name: string; kind: string; startLine: number; signature: string }> = [];
		let lastEnd = 0;
		for (const row of rows) {
			if (row.start_line <= lastEnd) {
				continue;
			}
			lastEnd = Math.max(lastEnd, row.end_line);
			members.push({ name: row.name, kind: row.kind, startLine: row.start_line, signature: row.signature });
		}
		return members;
	}

	/**
	 * Import hops first (up to 3, score decays 0.75 per hop), then a small budget of structural neighbors that imports
	 * do not show: tests and the code under test, base classes and subclasses, callers and callees, barrel and siblings.
	 */
	private expandRelated(hits: readonly CodeIndexHit[], limit: number, maxHops = 3): CodeIndexHit[] {
		const out = [...hits];
		const seen = new Set(hits.map(hit => hit.path));
		type QueueItem = { path: string; hop: number; score: number };
		const queue: QueueItem[] = hits.slice(0, 8).map(hit => ({ path: hit.path, hop: 0, score: hit.score }));
		hops: while (queue.length > 0 && out.length < limit * 2) {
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
					lane: 'related',
					score,
					reason: neighbor.reason,
				});
				queue.push({ path: neighbor.path, hop: current.hop + 1, score });
				if (out.length >= limit * 2) {
					break hops;
				}
			}
		}
		try {
			out.push(...collectStructuralRelated(this.db, this.intel, hits, seen));
		} catch {
			// The structural neighbors are a bonus; the import hops above stand on their own.
		}
		return out;
	}

	private importNeighbors(filePath: string, limit: number): Array<{ path: string; via: string; startLine: number; text: string; reason: string }> {
		const normalized = normalizePath(filePath);
		// Files this one imports and files that import it are read separately, so a hub imported by hundreds of files
		// still shows what it imports.
		const imports = this.db.prepare(
			`SELECT imported, resolved, start_line FROM imports
			 WHERE path = ? AND resolved <> '' AND resolved <> ?
			 ORDER BY start_line LIMIT ?`,
		).all(normalized, normalized, limit * 2) as Array<{ imported: string; resolved: string; start_line: number }>;
		const importers = this.db.prepare(
			`SELECT path, imported, MIN(start_line) AS start_line FROM imports
			 WHERE resolved = ? AND path <> ?
			 GROUP BY path ORDER BY path LIMIT ?`,
		).all(normalized, normalized, limit * 2) as Array<{ path: string; imported: string; start_line: number }>;
		const out: Array<{ path: string; via: string; startLine: number; text: string; reason: string }> = [];
		const seen = new Set<string>();
		const add = (entry: { path: string; via: string; startLine: number; text: string; reason: string }): void => {
			if (out.length < limit && !seen.has(entry.path)) {
				seen.add(entry.path);
				out.push(entry);
			}
		};
		for (let index = 0; index < Math.max(imports.length, importers.length) && out.length < limit; index++) {
			const imported = imports[index];
			if (imported) {
				add({
					path: imported.resolved,
					via: imported.imported,
					startLine: imported.start_line,
					text: `imports ${imported.imported} -> ${imported.resolved}`,
					reason: `imported by ${normalized}`,
				});
			}
			const importer = importers[index];
			if (importer) {
				add({
					path: importer.path,
					via: importer.imported,
					startLine: importer.start_line,
					text: `imported by ${importer.path}`,
					reason: `imports ${normalized}`,
				});
			}
		}
		return out;
	}

	/**
	 * The nearest symbol that strictly encloses a span: it covers the whole span and is not the symbol the span is.
	 * `symbol` names the hit's own symbol so it is not returned as its own parent; `endLine` defaults to `startLine`.
	 */
	private findParentSymbol(filePath: string, startLine: number, symbol = '', endLine = startLine): {
		path: string;
		name: string;
		kind: string;
		start_line: number;
		end_line: number;
		signature: string;
	} | undefined {
		const rows = this.db.prepare(
			`SELECT path, name, kind, start_line, end_line, signature FROM symbols
			 WHERE path = ? AND start_line <= ? AND end_line >= ? AND end_line > start_line
			   AND kind NOT IN ('component-ref','env-key','relation','table','endpoint')
			 ORDER BY (end_line - start_line) ASC, start_line DESC LIMIT 12`,
		).all(filePath, startLine, endLine) as Array<{
			path: string;
			name: string;
			kind: string;
			start_line: number;
			end_line: number;
			signature: string;
		}>;
		return rows.find(row =>
			!(row.name === symbol && row.start_line === startLine)
			&& (row.start_line < startLine || row.end_line > endLine));
	}

	/** Boost recently modified files in ranking (mtime from files table). */
	private applyRecency(hits: readonly CodeIndexHit[], options?: CodeIndexQueryOptions): CodeIndexHit[] {
		if (hits.length === 0) {
			return [];
		}
		// Files the user has open or edited this session outrank files that merely changed on disk recently.
		const active = new Set((options?.activePaths ?? []).map(normalizePath));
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
			const ageBoost = ageDays <= 1 ? 1.25 : ageDays <= 7 ? 1.12 : ageDays <= 30 ? 1.05 : 1;
			// Files modified in the working tree, and their import neighbours, rank above files that merely changed recently.
			const workBoost = this.modifiedPaths.has(hit.path) ? 1.4 : this.modifiedNeighbors.has(hit.path) ? 1.15 : 1;
			const sessionBoost = active.has(hit.path) ? ACTIVE_PATH_BOOST : 1;
			return { ...hit, score: hit.score * ageBoost * Math.max(workBoost, sessionBoost) };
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
				'INSERT INTO symbols(path, name, kind, start_line, end_line, parent, signature, doc, exported) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
			);
			for (const symbol of extracted.symbols) {
				insertSymbol.run(
					extracted.path,
					symbol.name,
					symbol.kind,
					symbol.startLine,
					symbol.endLine,
					symbol.parent ?? '',
					symbol.signature ?? '',
					symbol.doc ?? '',
					symbol.exported ? 1 : 0,
				);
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
			const insertPackage = this.db.prepare('INSERT INTO packages(path, name, version, kind, ecosystem) VALUES (?, ?, ?, ?, ?)');
			for (const item of extracted.packages ?? []) {
				insertPackage.run(extracted.path, item.name, item.version, item.kind, item.ecosystem);
			}
			const insertEndpoint = this.db.prepare(
				'INSERT INTO endpoints(path, method, route, handler, handler_line, request_model, response_model, start_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
			);
			for (const item of extracted.endpoints ?? []) {
				insertEndpoint.run(extracted.path, item.method, item.route, item.handler, item.handlerLine, item.requestModel, item.responseModel, item.startLine);
			}
			const insertColumn = this.db.prepare(
				'INSERT INTO db_columns(path, table_name, column_name, col_type, nullable, primary_key, ref_table, ref_column, start_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
			);
			for (const item of extracted.dbColumns ?? []) {
				insertColumn.run(extracted.path, item.table, item.column, item.type, item.nullable ? 1 : 0, item.primaryKey ? 1 : 0, item.refTable, item.refColumn, item.startLine);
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
		this.db.prepare('DELETE FROM packages WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM endpoints WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM db_columns WHERE path = ?').run(filePath);
		this.db.prepare('DELETE FROM files WHERE path = ?').run(filePath);
	}

	/** Path lane: every path named in the query, else every identifier, else the whole query. Best score per file wins. */
	private queryPaths(query: string, limit: number, classified?: ClassifiedQuery): CodeIndexHit[] {
		const needles = classified ? [...classified.paths, ...classified.identifiers.slice(0, 6)] : [];
		if (needles.length === 0) {
			return this.queryPathsFor(query, limit);
		}
		const best = new Map<string, CodeIndexHit>();
		for (const needle of needles) {
			for (const hit of this.queryPathsFor(needle, limit)) {
				const existing = best.get(hit.path);
				if (!existing || hit.score > existing.score) {
					best.set(hit.path, hit);
				}
			}
		}
		return [...best.values()].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
	}

	private queryPathsFor(query: string, limit: number): CodeIndexHit[] {
		const rows = this.db.prepare('SELECT path FROM files').all() as Array<{ path: string }>;
		const scored: CodeIndexHit[] = [];
		for (const row of rows) {
			const score = pathMatchScore(row.path, query);
			if (score <= 0) {
				continue;
			}
			const lower = row.path.toLowerCase();
			scored.push({
				path: row.path,
				symbol: lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower,
				startLine: 1,
				text: row.path,
				lane: 'path',
				score,
			});
		}
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		return scored.slice(0, limit);
	}

	/** Indexed files that match one of the needles exactly (whole path, path suffix, basename with or without extension). */
	private exactPathFiles(needles: readonly string[]): string[] {
		const rows = this.db.prepare('SELECT path FROM files ORDER BY path').all() as Array<{ path: string }>;
		const out: string[] = [];
		for (const row of rows) {
			if (needles.some(needle => pathMatchScore(row.path, needle) >= PATH_EXACT_SCORE)) {
				out.push(row.path);
			}
		}
		return out;
	}

	/**
	 * Final ordering rules that need the class and the index, applied to a list that is already ranked:
	 *  - usage with a named identifier: the definition goes after the call sites (`demoteDefinitions`, `TEENVA_USAGE_ORDER=off` disables);
	 *  - a query that names a file (class path, or a single token that is a file name): files that match it exactly go first
	 *    (`pinExactPaths`, `TEENVA_PATH_PIN=off` disables).
	 */
	private orderForQuery(hits: CodeIndexHit[], text: string, classified: ClassifiedQuery): CodeIndexHit[] {
		return applyOrderContext(hits, this.orderingContext(text, classified), classified);
	}

	/**
	 * The index lookups the final ordering rules need (definition spans and referencing files for a usage query, exact
	 * path matches for a query that names a file). Split from `applyOrderContext`, the pure part, so the offline weight
	 * sweep can cache the context once per question and apply the same ordering to every fused list it scores.
	 */
	orderingContext(text: string, classified: ClassifiedQuery): OrderContext {
		const context: OrderContext = {};
		if (classified.class === 'usage' && usageOrderEnabled()) {
			try {
				context.usage = this.usageContext(classified);
			} catch {
				// Ordering is a refinement; the fused order stands when the lookup fails.
			}
		}
		if (pathPinEnabled()) {
			const needles = classified.class === 'path'
				? classified.paths
				: classified.paths.length === 0 && /^[\w.\-/]+$/.test(text) && text.length >= 3 ? [text] : [];
			if (needles.length > 0) {
				context.exact = this.exactPathFiles(needles);
			}
		}
		return context;
	}

	private usageContext(classified: ClassifiedQuery): OrderContext['usage'] {
		const names = [...new Set(classified.identifiers.filter(token => !/[.:]/.test(token)))].slice(0, 4);
		if (names.length === 0) {
			return undefined;
		}
		const definitions: Array<{ path: string; start: number; end: number }> = [];
		const referencing = new Set<string>();
		for (const name of names) {
			for (const row of this.db.prepare(
				`SELECT path, start_line, end_line FROM symbols
				 WHERE name = ? COLLATE NOCASE AND kind NOT IN ('component-ref','env-key','relation','table','endpoint') LIMIT 40`,
			).all(name) as Array<{ path: string; start_line: number; end_line: number }>) {
				definitions.push({ path: row.path, start: row.start_line, end: Math.max(row.end_line, row.start_line) });
			}
			for (const row of this.db.prepare('SELECT DISTINCT path FROM refs WHERE name = ? COLLATE NOCASE LIMIT 400').all(name) as Array<{ path: string }>) {
				referencing.add(row.path);
			}
		}
		return { definitions, referencing: [...referencing] };
	}

	/**
	 * The names to look up in the symbol and ref tables. Every identifier token of the query counts (not one stripped
	 * token); with no identifier in the query, the content words are used (exact match, prefix only for short queries).
	 */
	private symbolLookupTerms(query: string, classified?: ClassifiedQuery): { terms: string[]; fromIdentifiers: boolean; prefixTerms: boolean } {
		const clean = (value: string): string => value.replace(/[^A-Za-z0-9_$]/g, '');
		if (!classified) {
			const term = query.trim().replace(/[^A-Za-z0-9_]/g, '');
			return { terms: term.length >= 2 ? [term] : [], fromIdentifiers: true, prefixTerms: true };
		}
		const identifiers = classified.identifiers
			.filter(token => !/[.:]/.test(token))
			.map(clean)
			.filter(token => token.length >= 2);
		if (identifiers.length > 0) {
			return { terms: [...new Set(identifiers)].slice(0, 6), fromIdentifiers: true, prefixTerms: true };
		}
		const words = [...new Set(classified.terms.map(clean).filter(word => word.length >= 3))].slice(0, 4);
		// Plain words in natural language only count on an exact name: a prefix match on "persist" is noise.
		return { terms: words, fromIdentifiers: false, prefixTerms: false };
	}

	/** Symbol lane. Ordering: exact names, then prefix matches, then names that merely contain the term (camel-split). */
	private querySymbols(query: string, limit: number, classified?: ClassifiedQuery): CodeIndexHit[] {
		const { terms, fromIdentifiers, prefixTerms } = this.symbolLookupTerms(query, classified);
		if (terms.length === 0) {
			return [];
		}
		type Row = { path: string; name: string; kind: string; start_line: number };
		const like = (term: string): string => term.replace(/[\\%_]/g, match => `\\${match}`);
		const hits: CodeIndexHit[] = [];
		const seen = new Set<string>();
		const push = (rows: readonly Row[], score: number) => {
			for (const row of rows) {
				const key = `${row.path}:${row.start_line}:${row.name}`;
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				hits.push({
					path: row.path,
					symbol: row.name,
					startLine: row.start_line,
					text: `${row.kind} ${row.name}`,
					lane: 'symbol',
					score,
				});
			}
		};
		for (const term of terms) {
			push(this.db.prepare(
				`SELECT path, name, kind, start_line FROM symbols
				 WHERE name = ? COLLATE NOCASE
				 ORDER BY path, start_line LIMIT ?`,
			).all(term, limit) as Row[], 100);
		}
		if (prefixTerms) {
			for (const term of terms) {
				push(this.db.prepare(
					`SELECT path, name, kind, start_line FROM symbols
					 WHERE name LIKE ? ESCAPE '\\' AND name != ? COLLATE NOCASE
					 ORDER BY length(name), path, start_line LIMIT ?`,
				).all(`${like(term)}%`, term, limit) as Row[], 70);
			}
		}
		if (fromIdentifiers) {
			for (const term of terms) {
				if (term.length < 4) {
					continue;
				}
				push(this.db.prepare(
					`SELECT path, name, kind, start_line FROM symbols
					 WHERE name LIKE ? ESCAPE '\\' AND name NOT LIKE ? ESCAPE '\\'
					 ORDER BY length(name), path, start_line LIMIT ?`,
				).all(`%${like(term)}%`, `${like(term)}%`, limit) as Row[], 50);
			}
		}
		return hits.slice(0, limit);
	}

	/**
	 * FTS lane. Tries, in order, the quoted or error phrase, an AND of quoted terms, and an OR of prefix terms; the first
	 * attempt that returns rows wins. Columns are weighted: bm25(text 1.0, symbol 5.0, path 2.0).
	 */
	private queryFts(query: string, limit: number, classified?: ClassifiedQuery): CodeIndexHit[] {
		const attempts = ftsAttempts(classified?.rewritten ?? query, classified);
		for (const match of attempts) {
			const hits = this.runFts(match, limit);
			if (hits.length > 0) {
				return hits;
			}
		}
		return [];
	}

	private runFts(match: string, limit: number): CodeIndexHit[] {
		try {
			const rows = this.db.prepare(
				`SELECT c.path AS path, c.symbol AS symbol, c.start_line AS start_line, c.text AS text,
				        bm25(chunks_fts, ${FTS_WEIGHT_TEXT}, ${FTS_WEIGHT_SYMBOL}, ${FTS_WEIGHT_PATH}) AS rank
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

	/** Graph lane: import edges for every path or identifier named in the query (else the whole query, as before). */
	private queryGraph(query: string, limit: number, classified?: ClassifiedQuery): CodeIndexHit[] {
		const needles = classified
			? [...classified.paths, ...classified.identifiers.filter(token => !/[.:]/.test(token)).slice(0, 4)]
			: [];
		if (needles.length === 0) {
			return this.queryGraphFor(query, limit);
		}
		const merged: CodeIndexHit[] = [];
		const seen = new Set<string>();
		for (const needle of needles) {
			for (const hit of this.queryGraphFor(needle, limit)) {
				const key = `${hit.path}:${hit.startLine}:${hit.symbol}`;
				if (!seen.has(key)) {
					seen.add(key);
					merged.push(hit);
				}
			}
		}
		return merged.sort((a, b) => b.score - a.score).slice(0, limit);
	}

	private queryGraphFor(query: string, limit: number): CodeIndexHit[] {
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

	/** Ref lane: definitions first, then usages, for every identifier token in the query. */
	private queryRefs(query: string, limit: number, classified?: ClassifiedQuery): CodeIndexHit[] {
		const lookup = this.symbolLookupTerms(query, classified);
		if (lookup.terms.length === 0 || !lookup.fromIdentifiers) {
			return [];
		}
		type Row = { path: string; name: string; kind: string; start_line: number };
		const defs: Row[] = [];
		const refs: Row[] = [];
		for (const term of lookup.terms) {
			defs.push(...this.db.prepare(
				`SELECT path, name, kind, start_line FROM symbols
				 WHERE name = ? COLLATE NOCASE
				 ORDER BY path, start_line LIMIT ?`,
			).all(term, limit) as Row[]);
			refs.push(...this.db.prepare(
				`SELECT path, name, kind, start_line FROM refs
				 WHERE name = ? COLLATE NOCASE
				 ORDER BY path, start_line LIMIT ?`,
			).all(term, limit) as Row[]);
		}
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

/**
 * Reciprocal rank fusion. `weights[i]` multiplies every contribution of `lanes[i]` (default 1; a weight of 0 or less drops
 * the lane). Without weights this is plain RRF, as before.
 */
export function reciprocalRankFusion(
	lanes: readonly CodeIndexHit[][],
	limit: number,
	k = 60,
	weights?: readonly number[],
): CodeIndexHit[] {
	const scores = new Map<string, { hit: CodeIndexHit; score: number }>();
	lanes.forEach((lane, laneIndex) => {
		const weight = weights?.[laneIndex] ?? 1;
		if (!(weight > 0)) {
			return;
		}
		lane.forEach((hit, index) => {
			const key = `${hit.path}:${hit.startLine}:${hit.symbol}`;
			const add = weight / (k + index + 1);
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
	});
	return [...scores.values()]
		.sort((a, b) => b.score - a.score || a.hit.path.localeCompare(b.hit.path) || a.hit.startLine - b.hit.startLine)
		.slice(0, limit)
		.map(item => ({ ...item.hit, score: item.score }));
}

/** What the final ordering rules need from the index for one query (see `CodeIndexStore.orderingContext`). */
export interface OrderContext {
	/** Usage query with a named identifier: where it is defined and which files reference it. */
	usage?: { definitions: Array<{ path: string; start: number; end: number }>; referencing: string[] };
	/** Query that names a file: the indexed files that match it exactly. */
	exact?: string[];
}

/**
 * The pure half of `orderForQuery`: usage ordering (definition after the call sites) and the exact-path pin, on a ranked
 * list and a looked-up `OrderContext`. Same code path as production, no database.
 */
export function applyOrderContext(hits: CodeIndexHit[], context: OrderContext, classified: ClassifiedQuery): CodeIndexHit[] {
	let out = hits;
	const usage = context.usage;
	if (classified.class === 'usage' && usageOrderEnabled() && out.length > 1 && usage && usage.definitions.length > 0) {
		const referencing = new Set(usage.referencing);
		const roleOf = (hit: CodeIndexHit): UsageRole => {
			const end = Math.max(hit.endLine ?? hit.startLine, hit.startLine);
			if (usage.definitions.some(def => def.path === hit.path && hit.startLine <= def.end && end >= def.start)) {
				return 'definition';
			}
			return referencing.has(hit.path) || hit.lane === 'ref' ? 'reference' : 'other';
		};
		out = demoteDefinitions(out, roleOf);
	}
	// Many files share a name like `index.ts`; a pin that big says nothing.
	const exact = context.exact ?? [];
	if (pathPinEnabled() && out.length > 0 && exact.length > 0 && exact.length <= 4) {
		out = pinExactPaths(out, exact, filePath => ({
			path: filePath,
			symbol: filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase(),
			startLine: 1,
			text: filePath,
			lane: 'path',
			score: 0,
		}));
	}
	return out;
}

/** Ranked hits per lane, as each lane returns them. A missing or empty lane contributes nothing. */
export type LaneHitLists = Partial<Record<'path' | 'symbol' | 'fts' | 'hash' | 'graph' | 'ref' | 'neural', CodeIndexHit[]>>;

/**
 * The fusion stages of `queryAsync` on already-computed lane lists: the six lexical lanes fused with the class weights
 * (as `lexicalSearch` does), then the neural list fused with that result at `[1, weights.neural]` (as `queryAsync` does).
 * `limit` is the caller's `queryAsync` limit. Used by the offline weight sweep, which caches the lane lists once and
 * fuses them with many weight tables. Same function, same constants as production, so the sweep scores what production fuses.
 */
export function fuseLaneHits(lists: LaneHitLists, weights: LaneWeights, limit = 12): CodeIndexHit[] {
	const wide = Math.max(limit * 2, 16);
	const lexical = reciprocalRankFusion(
		[lists.path ?? [], lists.symbol ?? [], lists.fts ?? [], lists.hash ?? [], lists.graph ?? [], lists.ref ?? []],
		wide,
		60,
		[weights.path, weights.symbol, weights.fts, weights.hash, weights.graph, weights.ref],
	);
	const neural = weights.neural > 0 ? lists.neural ?? [] : [];
	return neural.length > 0 ? reciprocalRankFusion([lexical, neural], wide, 60, [1, weights.neural]) : lexical;
}

export function codeIndexDbPath(workspaceRoot: string): string {
	return path.join(workspaceIndexDir(workspaceRoot), CODE_INDEX_DB_NAME);
}

function loadWorkspaceAliases(workspaceRoot: string, knownPaths?: ReadonlySet<string>): AliasResolver {
	const resolver = emptyAliasResolver();
	const readText = (relative: string): string | undefined => {
		try {
			return readFileSync(path.join(workspaceRoot, relative), 'utf8');
		} catch {
			return undefined;
		}
	};
	for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json']) {
		const content = readText(name);
		if (content !== undefined) {
			const parsed = parseTsconfigPaths(content, '.');
			resolver.baseUrl = parsed.baseUrl || resolver.baseUrl;
			resolver.aliases.push(...parsed.aliases);
		}
	}
	// Monorepo: nested tsconfig/jsconfig files scope their `paths` to their own directory, and every workspace
	// package.json that names itself becomes an alias onto that package's source.
	const packages: Array<{ dir: string; name: string; entry: string }> = [];
	let nestedConfigs = 0;
	let nestedManifests = 0;
	for (const filePath of [...(knownPaths ?? [])].sort()) {
		const base = filePath.slice(filePath.lastIndexOf('/') + 1);
		const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
		if (!dir) {
			continue;
		}
		if ((base === 'tsconfig.json' || base === 'jsconfig.json') && nestedConfigs < 120) {
			nestedConfigs++;
			const content = readText(filePath);
			if (content !== undefined) {
				resolver.aliases.push(...parseTsconfigPaths(content, dir, dir).aliases);
			}
		} else if (base === 'package.json' && nestedManifests < 300) {
			nestedManifests++;
			const content = readText(filePath);
			const identity = content === undefined ? undefined : packageIdentity(content);
			if (identity) {
				packages.push({ dir, ...identity });
			}
		}
	}
	const rootManifest = readText('package.json');
	const rootIdentity = rootManifest === undefined ? undefined : packageIdentity(rootManifest);
	if (rootIdentity) {
		packages.push({ dir: '.', ...rootIdentity });
	}
	resolver.aliases.push(...workspacePackageAliases(packages));
	resolver.pythonRoots = inferPythonRoots(knownPaths ?? new Set());
	return resolver;
}

function normalizePath(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Score of a whole-path or basename match; at or above this the file is named by the query. */
export const PATH_EXACT_SCORE = 100;

const EXTENSION = /\.[a-z][a-z0-9]{0,5}$/;

function stripExtension(value: string): string {
	return value.replace(EXTENSION, '');
}

/** Name without separators, for `plan-guard` against `planGuard`. */
function compactName(value: string): string {
	return value.replace(/[-_.\s]+/g, '');
}

function baseOf(value: string): string {
	return value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
}

/**
 * How well an indexed path matches a path needle taken from a query. 100 is exact: the whole path, a path suffix
 * (`extraTools/codeIntelTools.ts` matches `src/extraTools/codeIntelTools.ts` and nothing else), the file path as the tail of a longer
 * needle (absolute path, `../x/y.ts`), or the basename with or without its extension (`turn-timing` is `turn-timing.ts`
 * and not `turn-timing.test.ts`). Below that, in order: same name with other separators or case (90), name starts with
 * the needle (80, no directory in the needle), needle inside the path (50) or inside the basename (40), the same basename in
 * another directory when the needle has directories (60), a substring of the name ignoring separators (35). 0: no match.
 */
export function pathMatchScore(filePath: string, rawNeedle: string): number {
	const needle = normalizePath(rawNeedle.trim()).toLowerCase().replace(/^(?:\.\.\/)+/, '');
	if (!needle) {
		return 0;
	}
	const lower = filePath.toLowerCase();
	const bare = stripExtension(lower);
	if (lower === needle || lower.endsWith(`/${needle}`) || needle.endsWith(`/${lower}`) || bare === needle || bare.endsWith(`/${needle}`)) {
		return PATH_EXACT_SCORE;
	}
	const hasDir = needle.includes('/');
	const base = baseOf(lower);
	const basename = baseOf(needle);
	if (!basename) {
		return 0;
	}
	const needleStem = compactName(stripExtension(basename));
	if (needleStem.length >= 3 && compactName(stripExtension(base)) === needleStem && stripExtension(base) !== stripExtension(basename)) {
		return hasDir ? 55 : 90;
	}
	if (hasDir) {
		if (base === basename || stripExtension(base) === basename) {
			return 60;
		}
		if (lower.includes(needle) && needle.length >= 2) {
			return 50;
		}
		return base.startsWith(basename) && basename.length >= 3 ? 45 : 0;
	}
	if (base.startsWith(basename) && basename.length >= 2) {
		return 80;
	}
	if (lower.includes(needle) && needle.length >= 2) {
		return 50;
	}
	if (base.includes(basename) && basename.length >= 3) {
		return 40;
	}
	return needleStem.length >= 4 && compactName(base).includes(needleStem) ? 35 : 0;
}

function preview(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length <= 240) {
		return trimmed;
	}
	return `${trimmed.slice(0, 240)}…`;
}

/** bm25 column weights for `chunks_fts(text, symbol, path)`: a symbol or path hit counts more than a body hit. */
const FTS_WEIGHT_TEXT = 1.0;
const FTS_WEIGHT_SYMBOL = 5.0;
const FTS_WEIGHT_PATH = 2.0;

function ftsTerms(query: string, max: number): string[] {
	const terms = splitCamel(query)
		.toLowerCase()
		.split(/[^a-z0-9_]+/)
		.map(term => term.trim())
		.filter(term => term.length >= 2);
	return [...new Set(terms)].slice(0, max);
}

/**
 * FTS5 MATCH string for a query. `and` (default): every term quoted, up to 8 terms. `or`: quoted prefix terms joined
 * with OR, up to 12, for long natural-language queries where the AND form finds nothing. Terms only contain
 * `[a-z0-9_]`, and quotes are stripped, so user text cannot inject FTS syntax.
 */
export function toFtsMatch(query: string, mode: 'and' | 'or' = 'and'): string | undefined {
	const terms = ftsTerms(query, mode === 'and' ? 8 : 12);
	if (terms.length === 0) {
		return undefined;
	}
	if (mode === 'or') {
		return terms.map(term => `"${term.replace(/"/g, '')}"*`).join(' OR ');
	}
	return terms.map(term => `"${term.replace(/"/g, '')}"`).join(' ');
}

/** FTS5 phrase query for quoted or error text: the words in order, punctuation dropped. */
export function toFtsPhrase(phrase: string): string | undefined {
	const words = phrase
		.toLowerCase()
		.split(/[^a-z0-9_]+/)
		.filter(word => word.length >= 1)
		.slice(0, 12);
	if (words.length < 2) {
		return undefined;
	}
	return `"${words.join(' ').replace(/"/g, '')}"`;
}

/** The MATCH strings to try, in order: phrase (quoted or error text), AND of terms, OR of prefix terms. */
function ftsAttempts(query: string, classified?: ClassifiedQuery): string[] {
	const attempts: string[] = [];
	if (classified?.phrase) {
		const phrase = toFtsPhrase(classified.phrase);
		if (phrase) {
			attempts.push(phrase);
		}
	}
	const all = toFtsMatch(query, 'and');
	if (all) {
		attempts.push(all);
	}
	const any = toFtsMatch(query, 'or');
	if (any) {
		attempts.push(any);
	}
	return attempts;
}

function splitCamel(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_./-]+/g, ' ');
}

function expandForFts(symbol: string, text: string): string {
	return `${text}\n${splitCamel(symbol)}`;
}

function mergeNeuralChunks(chunks: ExtractedChunk[]): ExtractedChunk[] {
	const out: ExtractedChunk[] = [];
	for (const chunk of chunks) {
		const previous = out[out.length - 1];
		if (previous && previous.text.length < 40) {
			out[out.length - 1] = { ...previous, text: `${previous.text}\n${chunk.text}` };
			continue;
		}
		out.push(chunk);
	}
	return out;
}
