/**
 * Repository-intelligence queries over the code index: symbol outline, definitions and references, import-graph
 * impact, architecture, HTTP endpoints, database schema, packages and environment variables.
 * Read-only. The store owns the database and hands it in.
 */

import type { DatabaseSync } from 'node:sqlite';
import { hubFiles, importCycles, moduleMap, reachable, shortestPath, type Edge, type Reached } from './graph.ts';
import { composeRoute, routeMatches } from './endpoints.ts';
import { patternLinesFromIndex } from './patterns.ts';

export interface OutlineSymbol {
	name: string;
	kind: string;
	startLine: number;
	endLine: number;
	parent: string;
	signature: string;
	doc: string;
	exported: boolean;
}

export interface DefinitionHit extends OutlineSymbol {
	path: string;
	score: number;
}

export interface ReferenceHit {
	path: string;
	name: string;
	kind: string;
	startLine: number;
	inScope: boolean;
}

export interface EndpointInfo {
	method: string;
	route: string;
	path: string;
	handler: string;
	handlerLine: number;
	requestModel: string;
	responseModel: string;
	startLine: number;
}

export interface TableInfo {
	table: string;
	path: string;
	columns: Array<{ name: string; type: string; nullable: boolean; primaryKey: boolean; references?: { table: string; column: string } }>;
}

export interface ArchitectureInfo {
	fileCount: number;
	modules: Array<{ name: string; fileCount: number }>;
	moduleEdges: Array<{ from: string; to: string; count: number }>;
	layers?: string[];
	entrypoints: string[];
	hubs: Array<{ path: string; importers: number }>;
	cycles: string[][];
	/** Dominant patterns and conventions (at most 3 short lines with evidence counts), from `patterns.ts`. */
	patterns?: string[];
	/** Prose summary written by the Teenva backend, when the user is signed in. Never set by the local query. */
	summary?: string;
}

const ENTRY_BASENAME = /^(?:main|index|app|server|cli|__main__|manage|run|start|bootstrap|extension)\.[a-z]+$|^\+server\.[a-z]+$|^\+page\.[a-z]+$/i;

export class CodeIntel {
	private readonly db: DatabaseSync;

	constructor(db: DatabaseSync) {
		this.db = db;
	}

	private all<T>(sql: string, ...params: Array<string | number>): T[] {
		return this.db.prepare(sql).all(...params) as T[];
	}

	/** Read-only row access for the static-analysis modules (patterns, quality, refactor signals, docs sync). SELECT only. */
	rows<T>(sql: string, ...params: Array<string | number>): T[] {
		if (!/^\s*select\b/i.test(sql)) {
			throw new Error('CodeIntel.rows accepts SELECT statements only');
		}
		return this.all<T>(sql, ...params);
	}

	outline(filePath: string): OutlineSymbol[] {
		const rows = this.all<{ name: string; kind: string; start_line: number; end_line: number; parent: string; signature: string; doc: string; exported: number }>(
			`SELECT name, kind, start_line, end_line, parent, signature, doc, exported FROM symbols
			 WHERE path = ? AND kind NOT IN ('component-ref', 'env-key', 'relation') ORDER BY start_line, end_line DESC`,
			filePath,
		);
		return rows.map(row => ({
			name: row.name,
			kind: row.kind,
			startLine: row.start_line,
			endLine: row.end_line,
			parent: row.parent,
			signature: row.signature,
			doc: row.doc,
			exported: row.exported === 1,
		}));
	}

	private importedFiles(filePath: string): Set<string> {
		return new Set(this.all<{ resolved: string }>(`SELECT DISTINCT resolved FROM imports WHERE path = ? AND resolved <> ''`, filePath).map(row => row.resolved));
	}

	/** Where a name is defined. A definition in the asking file, or in a file it imports, ranks first. */
	definitions(name: string, fromPath = '', limit = 20): DefinitionHit[] {
		const rows = this.all<{ path: string; name: string; kind: string; start_line: number; end_line: number; parent: string; signature: string; doc: string; exported: number }>(
			`SELECT path, name, kind, start_line, end_line, parent, signature, doc, exported FROM symbols
			 WHERE name = ? COLLATE NOCASE AND kind NOT IN ('component-ref', 'env-key', 'relation') LIMIT 200`,
			name,
		);
		const imported = fromPath ? this.importedFiles(fromPath) : new Set<string>();
		const fromDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
		return rows.map(row => {
			let score = row.name === name ? 100 : 80;
			if (fromPath && row.path === fromPath) {
				score += 40;
			} else if (imported.has(row.path)) {
				score += 30;
			} else if (fromDir && row.path.startsWith(`${fromDir}/`)) {
				score += 10;
			}
			if (row.exported === 1) {
				score += 5;
			}
			return {
				path: row.path,
				name: row.name,
				kind: row.kind,
				startLine: row.start_line,
				endLine: row.end_line,
				parent: row.parent,
				signature: row.signature,
				doc: row.doc,
				exported: row.exported === 1,
				score,
			};
		}).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine).slice(0, limit);
	}

	/** Usages of a name. `inScope` means the referencing file is the defining file or imports it. */
	references(name: string, fromPath = '', limit = 60): { references: ReferenceHit[]; definitionFiles: string[] } {
		const definitionFiles = [...new Set(this.definitions(name, fromPath, 40).map(hit => hit.path))];
		const rows = this.all<{ path: string; name: string; kind: string; start_line: number }>(
			`SELECT path, name, kind, start_line FROM refs WHERE name = ? COLLATE NOCASE AND kind NOT IN ('env-use', 'api-call') ORDER BY path, start_line LIMIT 600`,
			name,
		);
		const scopeCache = new Map<string, boolean>();
		const inScope = (filePath: string): boolean => {
			let cached = scopeCache.get(filePath);
			if (cached === undefined) {
				const imported = this.importedFiles(filePath);
				cached = definitionFiles.some(file => file === filePath || imported.has(file));
				scopeCache.set(filePath, cached);
			}
			return cached;
		};
		const hits = rows.map(row => ({ path: row.path, name: row.name, kind: row.kind, startLine: row.start_line, inScope: inScope(row.path) }));
		hits.sort((a, b) => Number(b.inScope) - Number(a.inScope) || a.path.localeCompare(b.path) || a.startLine - b.startLine);
		return { references: hits.slice(0, limit), definitionFiles };
	}

	private enclosingSymbol(filePath: string, line: number): { name: string; kind: string; startLine: number } | undefined {
		const row = this.all<{ name: string; kind: string; start_line: number; end_line: number }>(
			`SELECT name, kind, start_line, end_line FROM symbols
			 WHERE path = ? AND start_line <= ? AND end_line >= ? AND kind NOT IN ('component-ref', 'env-key', 'relation', 'table', 'endpoint')
			 ORDER BY (end_line - start_line) ASC LIMIT 1`,
			filePath, line, line,
		)[0];
		return row ? { name: row.name, kind: row.kind, startLine: row.start_line } : undefined;
	}

	/**
	 * Who uses a symbol, as the functions that contain each use. A call graph edge links a reference to the enclosing
	 * definition, so the answer reads "createUser is called by registerRoute in routes/users.ts", not a bare line list.
	 */
	callers(name: string, fromPath = '', limit = 40): Array<{ path: string; caller: string; callerKind: string; callerLine: number; lines: number[]; inScope: boolean }> {
		const { references } = this.references(name, fromPath, 300);
		const groups = new Map<string, { path: string; caller: string; callerKind: string; callerLine: number; lines: number[]; inScope: boolean }>();
		for (const ref of references) {
			const enclosing = this.enclosingSymbol(ref.path, ref.startLine);
			const key = `${ref.path}::${enclosing?.name ?? ''}::${enclosing?.startLine ?? 0}`;
			const group = groups.get(key) ?? {
				path: ref.path,
				caller: enclosing?.name ?? '(top level)',
				callerKind: enclosing?.kind ?? '',
				callerLine: enclosing?.startLine ?? ref.startLine,
				lines: [],
				inScope: ref.inScope,
			};
			group.lines.push(ref.startLine);
			groups.set(key, group);
		}
		return [...groups.values()].sort((a, b) => Number(b.inScope) - Number(a.inScope) || a.path.localeCompare(b.path) || a.callerLine - b.callerLine).slice(0, limit);
	}

	/** What a function uses: every name referenced inside its body that resolves to an indexed definition. */
	callees(name: string, filePath: string, limit = 40): Array<{ name: string; path: string; kind: string; startLine: number }> {
		const bodies = this.all<{ start_line: number; end_line: number }>(
			`SELECT start_line, end_line FROM symbols WHERE path = ? AND name = ? COLLATE NOCASE AND kind NOT IN ('component-ref', 'env-key', 'relation') ORDER BY start_line LIMIT 3`,
			filePath, name,
		);
		const seen = new Set<string>();
		const out: Array<{ name: string; path: string; kind: string; startLine: number }> = [];
		for (const body of bodies) {
			const refs = this.all<{ name: string }>(
				`SELECT DISTINCT name FROM refs WHERE path = ? AND start_line >= ? AND start_line <= ? AND kind NOT IN ('env-use', 'api-call') LIMIT 400`,
				filePath, body.start_line, body.end_line,
			);
			for (const ref of refs) {
				if (ref.name === name || seen.has(ref.name)) {
					continue;
				}
				const target = this.definitions(ref.name, filePath, 1)[0];
				if (!target || target.score < 90) {
					continue;
				}
				seen.add(ref.name);
				out.push({ name: target.name, path: target.path, kind: target.kind, startLine: target.startLine });
				if (out.length >= limit) {
					return out;
				}
			}
		}
		return out;
	}

	/** File-level import edges between indexed files. */
	edges(): Edge[] {
		return this.all<{ path: string; resolved: string }>(
			`SELECT DISTINCT i.path AS path, i.resolved AS resolved FROM imports i
			 JOIN files f ON f.path = i.resolved WHERE i.resolved <> '' AND i.resolved <> i.path`,
		).map(row => ({ from: row.path, to: row.resolved }));
	}

	dependentsOf(filePath: string, depth = 3, limit = 200): { reached: Reached[]; truncated: boolean } {
		return reachable(this.edges(), filePath, Math.max(1, Math.min(depth, 8)), true, limit);
	}

	dependenciesOf(filePath: string, depth = 1, limit = 200): { reached: Reached[]; truncated: boolean } {
		return reachable(this.edges(), filePath, Math.max(1, Math.min(depth, 8)), false, limit);
	}

	/** Files a path re-exports through, when it is a barrel: everything it imports with a `reexport` kind. */
	barrelTargets(filePath: string): string[] {
		return this.all<{ resolved: string }>(`SELECT DISTINCT resolved FROM imports WHERE path = ? AND kind = 'reexport' AND resolved <> ''`, filePath).map(row => row.resolved);
	}

	dependencyPath(from: string, to: string): string[] | undefined {
		return shortestPath(this.edges(), from, to);
	}

	architecture(): ArchitectureInfo {
		const paths = this.all<{ path: string }>('SELECT path FROM files ORDER BY path').map(row => row.path);
		const edges = this.edges();
		const map = moduleMap(paths, edges);
		const importers = new Set(edges.map(edge => edge.to));
		const importing = new Set(edges.map(edge => edge.from));
		const entrypoints = paths.filter(filePath => ENTRY_BASENAME.test(filePath.split('/').pop() ?? '') || (importing.has(filePath) && !importers.has(filePath) && !/(?:test|spec)\b/i.test(filePath)))
			.sort((a, b) => Number(ENTRY_BASENAME.test(b.split('/').pop() ?? '')) - Number(ENTRY_BASENAME.test(a.split('/').pop() ?? '')) || a.localeCompare(b))
			.slice(0, 20);
		return {
			fileCount: paths.length,
			modules: map.modules.slice(0, 40),
			moduleEdges: map.edges.slice(0, 60),
			layers: map.layers,
			entrypoints,
			hubs: hubFiles(edges, 15),
			cycles: importCycles(edges),
			...patternsField(this),
		};
	}

	/** Prefixes of the routers mounted above a file, nearest mount first, following up to 3 mounts. */
	private mountPrefixes(filePath: string, depth = 0, seen = new Set<string>()): string[][] {
		if (depth >= 3 || seen.has(filePath)) {
			return [[]];
		}
		const mounts = this.all<{ path: string; route: string }>(`SELECT path, route FROM endpoints WHERE method = 'MOUNT' AND handler = ?`, filePath);
		if (mounts.length === 0) {
			return [[]];
		}
		const chains: string[][] = [];
		for (const mount of mounts.slice(0, 3)) {
			for (const outer of this.mountPrefixes(mount.path, depth + 1, new Set([...seen, filePath]))) {
				chains.push([...outer, mount.route]);
			}
		}
		return chains.slice(0, 3);
	}

	endpoints(filter: { method?: string; pathContains?: string; limit?: number } = {}): EndpointInfo[] {
		const rows = this.all<{ path: string; method: string; route: string; handler: string; handler_line: number; request_model: string; response_model: string; start_line: number }>(
			`SELECT path, method, route, handler, handler_line, request_model, response_model, start_line FROM endpoints WHERE method <> 'MOUNT' ORDER BY path, start_line LIMIT 2000`,
		);
		const method = filter.method?.trim().toUpperCase();
		const needle = filter.pathContains?.trim().toLowerCase();
		const out: EndpointInfo[] = [];
		for (const row of rows) {
			if (method && !row.method.split('|').includes(method)) {
				continue;
			}
			for (const chain of this.mountPrefixes(row.path)) {
				const route = composeRoute(row.route, chain);
				if (needle && !route.toLowerCase().includes(needle)) {
					continue;
				}
				out.push({
					method: row.method,
					route,
					path: row.path,
					handler: row.handler,
					handlerLine: row.handler_line,
					requestModel: row.request_model,
					responseModel: row.response_model,
					startLine: row.start_line,
				});
			}
		}
		return out.slice(0, filter.limit ?? 100);
	}

	/** Frontend calls that hit a route. The caller's path may carry a mount prefix the route lacks. */
	apiCallers(route: string, method = ''): Array<{ path: string; call: string; startLine: number }> {
		const rows = this.all<{ path: string; name: string; start_line: number }>(`SELECT path, name, start_line FROM refs WHERE kind = 'api-call' LIMIT 3000`);
		const wanted = method.trim().toUpperCase();
		const out: Array<{ path: string; call: string; startLine: number }> = [];
		for (const row of rows) {
			const space = row.name.indexOf(' ');
			const callMethod = row.name.slice(0, space);
			const callPath = row.name.slice(space + 1);
			if (wanted && wanted !== 'ROUTE' && callMethod !== wanted) {
				continue;
			}
			if (routeMatches(route, callPath)) {
				out.push({ path: row.path, call: row.name, startLine: row.start_line });
			}
		}
		return out.slice(0, 40);
	}

	dbSchema(table?: string): TableInfo[] {
		const rows = this.all<{ path: string; table_name: string; column_name: string; col_type: string; nullable: number; primary_key: number; ref_table: string; ref_column: string }>(
			table
				? 'SELECT path, table_name, column_name, col_type, nullable, primary_key, ref_table, ref_column FROM db_columns WHERE table_name = ? COLLATE NOCASE ORDER BY id'
				: 'SELECT path, table_name, column_name, col_type, nullable, primary_key, ref_table, ref_column FROM db_columns ORDER BY table_name, id LIMIT 4000',
			...(table ? [table] : []),
		);
		const tables = new Map<string, TableInfo>();
		for (const row of rows) {
			const key = row.table_name.toLowerCase();
			const info = tables.get(key) ?? { table: row.table_name, path: row.path, columns: [] };
			const existing = info.columns.find(item => item.name.toLowerCase() === row.column_name.toLowerCase());
			const column = existing ?? { name: row.column_name, type: row.col_type, nullable: row.nullable === 1, primaryKey: row.primary_key === 1 } as TableInfo['columns'][number];
			if (existing) {
				// A later ALTER TABLE or migration adds a foreign key or a type to a column seen before.
				existing.type = row.col_type || existing.type;
				existing.primaryKey = existing.primaryKey || row.primary_key === 1;
			} else {
				info.columns.push(column);
			}
			if (row.ref_table) {
				column.references = { table: row.ref_table, column: row.ref_column };
			}
			tables.set(key, info);
		}
		return [...tables.values()];
	}

	packages(name?: string): Array<{ path: string; name: string; version: string; kind: string; ecosystem: string }> {
		return name
			? this.all(`SELECT path, name, version, kind, ecosystem FROM packages WHERE name LIKE ? COLLATE NOCASE ORDER BY name LIMIT 300`, `%${name}%`)
			: this.all('SELECT path, name, version, kind, ecosystem FROM packages ORDER BY name LIMIT 500');
	}

	/** For each environment key defined in an env file, the files that read it, plus keys that code reads but no env file defines. */
	envUsage(): { defined: Array<{ key: string; definedIn: string[]; usedIn: string[] }>; undefinedKeys: Array<{ key: string; usedIn: string[] }> } {
		const defs = this.all<{ name: string; path: string }>(`SELECT name, path FROM symbols WHERE kind = 'env-key'`);
		const uses = this.all<{ name: string; path: string }>(`SELECT name, path FROM refs WHERE kind = 'env-use'`);
		const usedBy = new Map<string, Set<string>>();
		for (const row of uses) {
			const set = usedBy.get(row.name) ?? new Set<string>();
			set.add(row.path);
			usedBy.set(row.name, set);
		}
		const definedBy = new Map<string, Set<string>>();
		for (const row of defs) {
			const set = definedBy.get(row.name) ?? new Set<string>();
			set.add(row.path);
			definedBy.set(row.name, set);
		}
		const defined = [...definedBy.entries()].map(([key, files]) => ({ key, definedIn: [...files].sort(), usedIn: [...(usedBy.get(key) ?? [])].sort() })).sort((a, b) => a.key.localeCompare(b.key));
		const undefinedKeys = [...usedBy.entries()].filter(([key]) => !definedBy.has(key)).map(([key, files]) => ({ key, usedIn: [...files].sort() })).sort((a, b) => a.key.localeCompare(b.key));
		return { defined, undefinedKeys };
	}
}

function patternsField(intel: CodeIntel): { patterns?: string[] } {
	const lines = patternLinesFromIndex(intel);
	return lines.length > 0 ? { patterns: lines } : {};
}
