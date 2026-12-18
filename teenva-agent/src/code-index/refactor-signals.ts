/**
 * Local refactor signals (the L0 twin of the backend `/refactor-signals` endpoint, 4.9.B1). Computed from the local
 * SQLite index only, in the same shape as `RefactorSignals` in `coding-intel-client.ts`:
 * duplicate files by content hash, high fan-in, high fan-out, dead exports and large files.
 *
 * Dead exports are the risky signal, so the rule is conservative: only exported top-level declarations of
 * TypeScript/JavaScript files that other files import, with no reference by name anywhere else in the index, and never
 * in entry points, tests, barrels, framework-convention files or files that a public entry barrel re-exports.
 */

import { isFrameworkConventionFile, isJudgeablePath, isTestPath, normalizePathText, readWorkspaceFile, type IndexReader } from './analysis-paths.ts';
import { normalizeSymbolKind } from './symbol-kind.ts';

export const REFACTOR_FAN_IN = 20;
export const REFACTOR_FAN_OUT = 25;
/** Characters. About 1,000 lines of ordinary code. */
export const REFACTOR_LARGE_FILE_CHARS = 50_000;
/** Duplicates smaller than this are boilerplate (empty `__init__.py`, one-line barrels), not copy-paste. */
export const REFACTOR_MIN_DUPLICATE_CHARS = 400;
export const REFACTOR_DEFAULT_LIMIT = 20;

const DEAD_EXPORT_KINDS = new Set(['function', 'class', 'interface', 'type', 'enum']);
const DEAD_EXPORT_LANGUAGES = new Set(['typescript', 'javascript']);
const REF_BATCH = 300;
const MAX_IMPORT_ROWS = 400_000;

export interface LocalRefactorSignals {
	exists: boolean;
	duplicates: Array<{ content_hash: string; paths: string[] }>;
	high_fan_in: Array<{ path: string; importers: number }>;
	high_fan_out: Array<{ path: string; imports: number }>;
	dead_exports: Array<{ path: string; symbol: string; line?: number }>;
	large_files: Array<{ path: string; size: number }>;
}

interface FileRow {
	path: string;
	content_hash: string;
	language: string;
	size: number;
}

function duplicates(files: readonly FileRow[], limit: number): LocalRefactorSignals['duplicates'] {
	const groups = new Map<string, FileRow[]>();
	for (const file of files) {
		if (!file.content_hash || file.size < REFACTOR_MIN_DUPLICATE_CHARS || !isJudgeablePath(file.path, file.language)) {
			continue;
		}
		const list = groups.get(file.content_hash) ?? [];
		list.push(file);
		groups.set(file.content_hash, list);
	}
	return [...groups.entries()]
		.filter(([, list]) => list.length >= 2)
		.sort((a, b) => b[1][0].size * (b[1].length - 1) - a[1][0].size * (a[1].length - 1) || a[0].localeCompare(b[0]))
		.slice(0, limit)
		.map(([hash, list]) => ({ content_hash: hash, paths: list.map(file => file.path).sort().slice(0, 8) }));
}

function importGraph(reader: IndexReader): { fanIn: Map<string, number>; fanOut: Map<string, number>; barrels: Set<string>; reexports: Map<string, string[]>; importersOf: Map<string, number> } {
	const fanIn = new Map<string, Set<string>>();
	const importersAll = new Map<string, number>();
	const edges = reader.rows<{ path: string; resolved: string }>(
		`SELECT DISTINCT path, resolved FROM imports WHERE resolved <> '' AND resolved <> path AND kind <> 'reexport' LIMIT ${MAX_IMPORT_ROWS}`,
	);
	for (const edge of edges) {
		importersAll.set(edge.resolved, (importersAll.get(edge.resolved) ?? 0) + 1);
		if (isTestPath(edge.path)) {
			continue;
		}
		const set = fanIn.get(edge.resolved) ?? new Set<string>();
		set.add(edge.path);
		fanIn.set(edge.resolved, set);
	}
	const fanOut = new Map<string, number>();
	for (const row of reader.rows<{ path: string; n: number }>(`SELECT path, COUNT(DISTINCT imported) AS n FROM imports WHERE kind <> 'reexport' GROUP BY path HAVING n >= ?`, REFACTOR_FAN_OUT)) {
		fanOut.set(row.path, row.n);
	}
	const reexports = new Map<string, string[]>();
	for (const row of reader.rows<{ path: string; resolved: string }>(`SELECT DISTINCT path, resolved FROM imports WHERE kind = 'reexport' AND resolved <> ''`)) {
		const list = reexports.get(row.path) ?? [];
		list.push(row.resolved);
		reexports.set(row.path, list);
	}
	const barrels = new Set(reader.rows<{ path: string }>(`SELECT DISTINCT path FROM imports WHERE kind = 'reexport'`).map(row => row.path));
	return { fanIn: new Map([...fanIn].map(([key, set]) => [key, set.size] as const)), fanOut, barrels, reexports, importersOf: importersAll };
}

/** Files a barrel with no importers exposes to the outside world: its re-export targets, followed through nested barrels. */
function publicSurface(barrels: ReadonlySet<string>, reexports: ReadonlyMap<string, string[]>, importersOf: ReadonlyMap<string, number>): Set<string> {
	const surface = new Set<string>();
	const stack = [...barrels].filter(barrel => (importersOf.get(barrel) ?? 0) === 0);
	while (stack.length > 0) {
		const current = stack.pop() as string;
		for (const target of reexports.get(current) ?? []) {
			if (!surface.has(target)) {
				surface.add(target);
				stack.push(target);
			}
		}
	}
	return surface;
}

const DECLARATION_START = /^\s*(?:export\b|@)/;
const MAX_VERIFIED_IMPORTERS = 40;

function wordPattern(name: string): RegExp {
	return new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`);
}

/**
 * Last check of a candidate against the source text. The index is name based and misses some type positions and marks
 * a nested declaration as exported, so a candidate must (1) be declared with `export`, (2) not appear again in its own
 * file outside its declaration, and (3) not appear in any file that imports its file (including barrels).
 */
function confirmedDead(reader: IndexReader, root: string, row: { path: string; name: string; start_line: number; end_line: number }): boolean {
	const own = readWorkspaceFile(root, row.path);
	if (own === undefined) {
		return false;
	}
	const lines = own.split('\n');
	if (!DECLARATION_START.test(lines[row.start_line - 1] ?? '')) {
		return false;
	}
	const word = wordPattern(row.name);
	for (let index = 0; index < lines.length; index++) {
		if ((index + 1 < row.start_line || index + 1 > row.end_line) && word.test(lines[index])) {
			return false;
		}
	}
	const importers = reader.rows<{ path: string }>(`SELECT DISTINCT path FROM imports WHERE resolved = ? AND path <> ?`, row.path, row.path).slice(0, MAX_VERIFIED_IMPORTERS);
	for (const importer of importers) {
		const text = readWorkspaceFile(root, importer.path);
		if (text === undefined || word.test(text)) {
			return false;
		}
	}
	return true;
}

function deadExports(reader: IndexReader, limit: number, graph: ReturnType<typeof importGraph>, files: readonly FileRow[], root: string | undefined): LocalRefactorSignals['dead_exports'] {
	const surface = publicSurface(graph.barrels, graph.reexports, graph.importersOf);
	const eligible = new Set(
		files
			.filter(file => DEAD_EXPORT_LANGUAGES.has(file.language) && isJudgeablePath(file.path, file.language) && !isFrameworkConventionFile(file.path))
			.filter(file => !graph.barrels.has(file.path) && !surface.has(file.path) && (graph.importersOf.get(file.path) ?? 0) > 0)
			.map(file => file.path),
	);
	const candidates = reader.rows<{ path: string; name: string; kind: string; start_line: number; end_line: number }>(
		`SELECT s.path, s.name, s.kind, s.start_line, s.end_line FROM symbols s
		 WHERE s.exported = 1 AND s.parent = ''
		   AND NOT EXISTS (
		     SELECT 1 FROM symbols o WHERE o.path = s.path AND o.id <> s.id AND o.start_line <= s.start_line AND o.end_line >= s.end_line
		       AND (o.start_line < s.start_line OR o.end_line > s.end_line)
		       AND (o.kind LIKE '%function%' OR o.kind LIKE '%method%' OR o.kind = 'lexical_declaration' OR o.kind = 'arrow_function'))
		 ORDER BY s.path, s.start_line LIMIT 20000`,
	).filter(row => eligible.has(row.path) && DEAD_EXPORT_KINDS.has(normalizeSymbolKind(row.kind)) && row.name !== 'default');
	if (candidates.length === 0) {
		return [];
	}
	// Where each candidate name is mentioned, in batches: `refs` has one row per use, case-insensitive on purpose.
	const names = [...new Set(candidates.map(row => row.name))];
	const mentioned = new Map<string, Array<{ path: string; line: number }>>();
	for (let offset = 0; offset < names.length; offset += REF_BATCH) {
		const batch = names.slice(offset, offset + REF_BATCH);
		const marks = batch.map(() => '?').join(', ');
		for (const row of reader.rows<{ name: string; path: string; start_line: number }>(
			`SELECT DISTINCT name, path, start_line FROM refs WHERE name COLLATE NOCASE IN (${marks}) AND kind NOT IN ('env-use', 'api-call')`,
			...batch,
		)) {
			const key = row.name.toLowerCase();
			const list = mentioned.get(key) ?? [];
			list.push({ path: row.path, line: row.start_line });
			mentioned.set(key, list);
		}
	}
	const sameName = new Map<string, number>();
	for (const row of candidates) {
		sameName.set(row.name.toLowerCase(), (sameName.get(row.name.toLowerCase()) ?? 0) + 1);
	}
	const dead: LocalRefactorSignals['dead_exports'] = [];
	for (const row of candidates) {
		const key = row.name.toLowerCase();
		// Two files exporting the same name: a reference cannot be attributed to one of them, so neither is called dead.
		if ((sameName.get(key) ?? 0) > 1) {
			continue;
		}
		const uses = mentioned.get(key) ?? [];
		const used = uses.some(use => use.path !== row.path || use.line < row.start_line || use.line > row.end_line);
		// Without the workspace root the text check is impossible, so type declarations (whose uses the index misses) are left out.
		if (!used && (root ? confirmedDead(reader, root, row) : !['interface', 'type'].includes(normalizeSymbolKind(row.kind)))) {
			dead.push({ path: row.path, symbol: row.name, line: row.start_line });
			if (dead.length >= limit) {
				break;
			}
		}
	}
	return dead;
}

/**
 * The refactor signals of the whole local index, in the backend's response shape. Pass the workspace `root` so dead-export
 * candidates are confirmed against the source text; without it the signal is index-only and weaker.
 */
export function localRefactorSignals(reader: IndexReader, limit = REFACTOR_DEFAULT_LIMIT, options: { root?: string } = {}): LocalRefactorSignals {
	const files = reader.rows<FileRow>(`SELECT path, content_hash, language, size FROM files`);
	if (files.length === 0) {
		return { exists: false, duplicates: [], high_fan_in: [], high_fan_out: [], dead_exports: [], large_files: [] };
	}
	const graph = importGraph(reader);
	const judge = (filePath: string): boolean => isJudgeablePath(filePath);
	return {
		exists: true,
		duplicates: duplicates(files, limit),
		high_fan_in: [...graph.fanIn.entries()]
			.filter(([filePath, count]) => count >= REFACTOR_FAN_IN && judge(filePath))
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.slice(0, limit)
			.map(([filePath, importers]) => ({ path: filePath, importers })),
		high_fan_out: [...graph.fanOut.entries()]
			.filter(([filePath]) => judge(filePath) && !graph.barrels.has(filePath))
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.slice(0, limit)
			.map(([filePath, imports]) => ({ path: filePath, imports })),
		dead_exports: deadExports(reader, limit, graph, files, options.root),
		large_files: files
			.filter(file => file.size > REFACTOR_LARGE_FILE_CHARS && isJudgeablePath(file.path, file.language))
			.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
			.slice(0, limit)
			.map(file => ({ path: normalizePathText(file.path), size: file.size })),
	};
}
