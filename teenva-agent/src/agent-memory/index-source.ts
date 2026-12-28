import type { ExtractedSymbol } from '../code-index/extract.ts';
import type { CodeIndexHit, CodeIndexStore } from '../code-index/store.ts';

export interface IndexedSymbol {
	path: string;
	name: string;
	kind: string;
	startLine: number;
	endLine: number;
	signature: string;
}

/** What the agent memory needs from the code index. */
export interface IndexSource {
	fileCount(): number;
	paths(): string[];
	contentHash(path: string): string | undefined;
	outline(path: string): ExtractedSymbol[];
	query(text: string, limit: number, activePaths?: readonly string[]): CodeIndexHit[];
	symbols(limit: number): IndexedSymbol[];
	definitions(name: string, fromPath?: string): IndexedSymbol[];
	callers(name: string, fromPath: string, limit: number): Array<{ path: string; name: string; line: number }>;
	callees(name: string, path: string, limit: number): Array<{ path: string; name: string; line: number }>;
	imports(path: string): string[];
	importers(path: string, limit: number): string[];
	importerCount(path: string): number;
	endpoints(): Array<{ method: string; route: string; path: string; handler: string; line: number }>;
	apiCallers(route: string, method: string): Array<{ path: string; line: number }>;
	tables(): Array<{ table: string; path: string }>;
	/** Places that mention an identifier. */
	mentions(name: string, limit: number): Array<{ path: string; line: number }>;
	/** Files whose code mentions a table name. */
	tableUsers(table: string, limit: number): Array<{ path: string; line: number }>;
	/** The indexed text of one symbol. */
	symbolText?(path: string, symbol: string): string;
	/** Every indexed file with its content hash. */
	fileHashes?(): Array<{ path: string; hash: string }>;
	/** The notable symbols of one file. */
	symbolsOf?(path: string): IndexedSymbol[];
	/** Changes whenever the index changes. */
	revision?(): string;
}

const VALUE_KINDS = new Set(['const', 'let', 'var', 'variable', 'property', 'field', 'config-key', 'script']);

/** False for short values such as `const parcel = {...}`. */
export function isNotable(kind: string, start: number, end: number): boolean {
	return !VALUE_KINDS.has(kind) || end - start >= 8;
}

export function indexSource(store: CodeIndexStore): IndexSource {
	const intel = store.intel;
	const symbol = (row: { path: string; name: string; kind: string; start_line: number; end_line: number; signature: string }): IndexedSymbol => ({
		path: row.path, name: row.name, kind: row.kind, startLine: row.start_line, endLine: row.end_line, signature: row.signature,
	});
	return {
		fileCount: () => store.fileCount(),
		paths: () => store.listPaths(),
		contentHash: path => store.getContentHash(path),
		outline: path => intel.outline(path),
		query: (text, limit, activePaths) => store.query(text, limit, { activePaths }).hits,
		symbols: limit => intel.rows<Parameters<typeof symbol>[0]>(
			`SELECT path, name, kind, start_line, end_line, signature FROM symbols WHERE kind NOT IN ('component-ref', 'env-key', 'relation') LIMIT ?`, limit,
		).map(symbol).filter(item => isNotable(item.kind, item.startLine, item.endLine)),
		definitions: (name, fromPath) => intel.definitions(name, fromPath ?? '', 5),
		callers: (name, fromPath, limit) => intel.callers(name, fromPath, limit).filter(hit => hit.inScope)
			.map(hit => ({ path: hit.path, name: VALUE_KINDS.has(hit.callerKind) ? '(top level)' : hit.caller, line: VALUE_KINDS.has(hit.callerKind) ? hit.lines[0] ?? hit.callerLine : hit.callerLine })),
		callees: (name, path, limit) => {
			const reachable = new Set([path, ...intel.rows<{ resolved: string }>(`SELECT DISTINCT resolved FROM imports WHERE path = ? AND resolved <> ''`, path).map(row => row.resolved)]);
			return intel.callees(name, path, limit * 4)
				.filter(hit => reachable.has(hit.path) && !VALUE_KINDS.has(hit.kind))
				.slice(0, limit)
				.map(hit => ({ path: hit.path, name: hit.name, line: hit.startLine }));
		},
		imports: path => intel.rows<{ resolved: string }>(`SELECT DISTINCT resolved FROM imports WHERE path = ? AND resolved <> '' LIMIT 60`, path).map(row => row.resolved),
		importers: (path, limit) => intel.rows<{ path: string }>(`SELECT DISTINCT path FROM imports WHERE resolved = ? LIMIT ?`, path, limit).map(row => row.path),
		importerCount: path => intel.rows<{ n: number }>(`SELECT count(DISTINCT path) AS n FROM imports WHERE resolved = ?`, path)[0]?.n ?? 0,
		endpoints: () => intel.endpoints({ limit: 500 }).map(item => ({ method: item.method, route: item.route, path: item.path, handler: item.handler, line: item.handlerLine || item.startLine })),
		apiCallers: (route, method) => intel.apiCallers(route, method).map(item => ({ path: item.path, line: item.startLine })),
		tables: () => intel.dbSchema().map(item => ({ table: item.table, path: item.path })),
		mentions: (name, limit) => intel.rows<{ path: string; start_line: number }>(
			`SELECT path, start_line FROM refs WHERE name = ? COLLATE NOCASE AND kind NOT IN ('env-use', 'api-call') LIMIT ?`, name, limit,
		).map(row => ({ path: row.path, line: row.start_line })),
		tableUsers: (table, limit) => {
			if (!/^\w+$/.test(table)) {
				return [];
			}
			return intel.rows<{ path: string; start_line: number }>(
				`SELECT c.path AS path, c.start_line AS start_line FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH ? LIMIT ?`,
				`"${table.toLowerCase()}"`, limit,
			).map(row => ({ path: row.path, line: row.start_line }));
		},
		fileHashes: () => intel.rows<{ path: string; hash: string }>(`SELECT path, content_hash AS hash FROM files`),
		symbolsOf: path => intel.rows<Parameters<typeof symbol>[0]>(
			`SELECT path, name, kind, start_line, end_line, '' AS signature FROM symbols WHERE path = ? AND kind NOT IN ('component-ref', 'env-key', 'relation')`, path,
		).map(symbol).filter(item => isNotable(item.kind, item.startLine, item.endLine)),
		revision: () => {
			const row = intel.rows<{ n: number; s: number; m: number }>(`SELECT count(*) AS n, coalesce(sum(size), 0) AS s, coalesce(max(mtime_ms), 0) AS m FROM files`)[0];
			const ids = intel.rows<{ a: number; b: number }>(`SELECT (SELECT coalesce(max(id), 0) FROM symbols) AS a, (SELECT coalesce(max(id), 0) FROM chunks) AS b`)[0];
			return `${row?.n}:${row?.s}:${row?.m}:${ids?.a}:${ids?.b}`;
		},
		symbolText: (path, name) => intel.rows<{ text: string }>(`SELECT text FROM chunks WHERE path = ? AND symbol = ? LIMIT 4`, path, name).map(row => row.text).join('\n'),
	};
}
