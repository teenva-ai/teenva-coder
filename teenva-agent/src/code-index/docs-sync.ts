/**
 * Docs-sync check (4.12.F2). When a public symbol or an HTTP route is added, removed or renamed, find the README, docs
 * and OpenAPI files that still describe the old name (stale) and the new public items nothing documents.
 *
 * Inputs are plain data: the list of changed files (the caller supplies it; this module never runs git) and the
 * local code index. The "before" state is an `ApiSnapshot`, taken earlier in the session or passed in. Without one
 * the check cannot tell what changed, so it falls back to listing public items of the changed files that no doc
 * mentions, and says so.
 *
 * No false confidence: an ambiguous name (short, or a common word) only counts as a mention when it is written as
 * code (`name`, `name(`, or inside a fenced block); changelogs are not documentation; and "undocumented" is reported only
 * when the docs of this repository demonstrably document its API at all.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isJudgeablePath, normalizePathText } from './analysis-paths.ts';
import type { CodeIntel } from './intel-queries.ts';
import { normalizeSymbolKind } from './symbol-kind.ts';

export const MAX_DOC_FILES = 300;
export const MAX_DOC_CHARS = 400_000;
/** Most items listed per section of the report. */
export const MAX_ITEMS = 12;
/** Mentions of one name kept per name. */
const MAX_MENTIONS = 4;
/** The repository must have at least this many exported names mentioned in its docs before "undocumented" means anything. */
export const MIN_DOCUMENTED_SYMBOLS = 3;
/** Names shorter than this, or common words, only count when written as code. */
const DISTINCT_NAME_LENGTH = 6;

const PUBLIC_KINDS = new Set(['function', 'class', 'interface', 'type', 'enum', 'struct', 'trait']);
const AMBIGUOUS_NAMES = new Set([
	'get', 'set', 'run', 'main', 'init', 'start', 'stop', 'open', 'close', 'read', 'write', 'load', 'save', 'send', 'list', 'create', 'update',
	'delete', 'remove', 'add', 'find', 'build', 'parse', 'render', 'handle', 'process', 'config', 'options', 'result', 'error', 'data', 'index',
	'user', 'users', 'item', 'items', 'file', 'files', 'name', 'type', 'value', 'state', 'event', 'client', 'server', 'test', 'util', 'utils',
]);
const DOC_FILE = /\.(?:md|mdx|rst|adoc|markdown)$/i;
const OPENAPI_FILE = /(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$/i;
const HISTORY_DOC = /(?:^|\/)(?:changelog|changes|history|releases?|news|migration|upgrading|upgrade)[^/]*$/i;
const SKIPPED_DOC_DIRS = new Set(['node_modules', 'vendor', '.teenva', '.git', 'third_party', 'dist', 'build', 'out']);

export interface PublicSymbol {
	name: string;
	kind: string;
	signature: string;
	line: number;
}

export interface PublicRoute {
	method: string;
	route: string;
	handler: string;
	line: number;
}

/** The public API of some files: exported top-level symbols and HTTP routes. */
export interface ApiSnapshot {
	capturedAt: number;
	symbols: Map<string, PublicSymbol[]>;
	routes: Map<string, PublicRoute[]>;
}

export interface DocMention {
	path: string;
	line: number;
	text: string;
}

export interface StaleItem {
	kind: 'symbol' | 'route';
	/** Old name, or `METHOD /route`. */
	name: string;
	change: 'removed' | 'renamed';
	newName?: string;
	/** The file that declared it. */
	source: string;
	docs: DocMention[];
}

export interface UndocumentedItem {
	kind: 'symbol' | 'route';
	name: string;
	path: string;
	line: number;
	/** `added` when an earlier snapshot shows it is new; `public` when the check cannot tell. */
	status: 'added' | 'renamed' | 'public';
}

export interface DocsSyncReport {
	basis: 'compared' | 'current-only';
	stale: StaleItem[];
	undocumented: UndocumentedItem[];
	/** What changed in the public API (names only), so the report can say "nothing changed". */
	added: string[];
	removed: string[];
	renamed: Array<{ from: string; to: string }>;
	docFilesScanned: number;
	notes: string[];
}

export interface DocFile {
	path: string;
	text: string;
}

export interface DocsSyncContext {
	intel: CodeIntel;
	root: string;
	/** An earlier snapshot of the public API. Defaults to the session baseline of `root`, when one exists. */
	before?: ApiSnapshot;
	/** Doc files to search instead of reading them from the index and disk (tests, or a caller that already has them). */
	docs?: DocFile[];
}

// ---------------------------------------------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------------------------------------------

function isPublicPath(filePath: string): boolean {
	return isJudgeablePath(filePath);
}

/** Exported top-level symbols and composed HTTP routes of the given files (every indexed file when `paths` is empty). */
export function captureApiSnapshot(intel: CodeIntel, paths: readonly string[] = []): ApiSnapshot {
	const wanted = new Set(paths.map(normalizePathText));
	const symbols = new Map<string, PublicSymbol[]>();
	const rows = intel.rows<{ path: string; name: string; kind: string; signature: string; start_line: number }>(
		// A declaration inside a function body is not public even though the extractor inherits the export flag for it.
		`SELECT s.path, s.name, s.kind, s.signature, s.start_line FROM symbols s
		 WHERE s.exported = 1 AND s.parent = ''
		   AND NOT EXISTS (
		     SELECT 1 FROM symbols o WHERE o.path = s.path AND o.id <> s.id AND o.start_line <= s.start_line AND o.end_line >= s.end_line
		       AND (o.start_line < s.start_line OR o.end_line > s.end_line)
		       AND (o.kind LIKE '%function%' OR o.kind LIKE '%method%' OR o.kind = 'lexical_declaration' OR o.kind = 'arrow_function'))
		 ORDER BY s.path, s.start_line`,
	);
	for (const row of rows) {
		if ((wanted.size > 0 && !wanted.has(row.path)) || !isPublicPath(row.path) || row.name.startsWith('_')) {
			continue;
		}
		const kind = normalizeSymbolKind(row.kind);
		if (!PUBLIC_KINDS.has(kind)) {
			continue;
		}
		const list = symbols.get(row.path) ?? [];
		list.push({ name: row.name, kind, signature: row.signature, line: row.start_line });
		symbols.set(row.path, list);
	}
	const routes = new Map<string, PublicRoute[]>();
	for (const endpoint of intel.endpoints({ limit: 5000 })) {
		if ((wanted.size > 0 && !wanted.has(endpoint.path)) || !isPublicPath(endpoint.path)) {
			continue;
		}
		const list = routes.get(endpoint.path) ?? [];
		list.push({ method: endpoint.method, route: endpoint.route, handler: endpoint.handler, line: endpoint.startLine });
		routes.set(endpoint.path, list);
	}
	return { capturedAt: Date.now(), symbols, routes };
}

const apiBaselines = new Map<string, ApiSnapshot>();

/** The session baseline of a workspace root, if one was taken. */
export function apiBaselineFor(root: string): ApiSnapshot | undefined {
	return apiBaselines.get(root);
}

/** Take the BEFORE snapshot of the whole index once per root and session. Cheap: two queries. */
export function ensureApiBaseline(root: string, intel: CodeIntel): ApiSnapshot {
	let snapshot = apiBaselines.get(root);
	if (!snapshot) {
		snapshot = captureApiSnapshot(intel);
		apiBaselines.set(root, snapshot);
	}
	return snapshot;
}

export function setApiBaseline(root: string, snapshot: ApiSnapshot | undefined): void {
	if (snapshot) {
		apiBaselines.set(root, snapshot);
	} else {
		apiBaselines.delete(root);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Diffing two snapshots
// ---------------------------------------------------------------------------------------------------------------

interface ApiDiff {
	addedSymbols: Array<PublicSymbol & { path: string; renamedFrom?: string }>;
	removedSymbols: Array<PublicSymbol & { path: string; renamedTo?: string }>;
	addedRoutes: Array<PublicRoute & { path: string; renamedFrom?: string }>;
	removedRoutes: Array<PublicRoute & { path: string; renamedTo?: string }>;
}

function signatureShape(symbol: PublicSymbol): string {
	return symbol.signature.replace(new RegExp(`\\b${symbol.name.replace(/[$]/g, '\\$')}\\b`, 'g'), '_').replace(/\s+/g, ' ').trim();
}

function words(name: string): string[] {
	return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').toLowerCase().split(' ').filter(word => word.length >= 3);
}

function sharesWord(a: string, b: string): boolean {
	const other = new Set(words(b));
	return words(a).some(word => other.has(word));
}

function routeKey(route: { method: string; route: string }): string {
	return `${route.method} ${normalizeRoute(route.route)}`;
}

export function diffApi(before: ApiSnapshot, current: ApiSnapshot, paths: readonly string[]): ApiDiff {
	const diff: ApiDiff = { addedSymbols: [], removedSymbols: [], addedRoutes: [], removedRoutes: [] };
	for (const filePath of paths.map(normalizePathText)) {
		const was = before.symbols.get(filePath) ?? [];
		const now = current.symbols.get(filePath) ?? [];
		const wasNames = new Set(was.map(item => item.name));
		const nowNames = new Set(now.map(item => item.name));
		const removed = was.filter(item => !nowNames.has(item.name));
		const added = now.filter(item => !wasNames.has(item.name));
		const usedAdded = new Set<PublicSymbol>();
		for (const gone of removed) {
			const sameKind = added.filter(item => !usedAdded.has(item) && item.kind === gone.kind);
			// A rename keeps the shape and shares a word with the old name; with one candidate each side it is the only reasonable pairing.
			const similar = sameKind.find(item => signatureShape(item) === signatureShape(gone) && sharesWord(item.name, gone.name));
			const onlyPair = !similar && removed.filter(item => item.kind === gone.kind).length === 1 && sameKind.length === 1 ? sameKind[0] : undefined;
			const match = similar ?? onlyPair;
			if (match) {
				usedAdded.add(match);
			}
			diff.removedSymbols.push({ ...gone, path: filePath, ...(match ? { renamedTo: match.name } : {}) });
		}
		for (const item of added) {
			const from = diff.removedSymbols.find(gone => gone.path === filePath && gone.renamedTo === item.name);
			diff.addedSymbols.push({ ...item, path: filePath, ...(from ? { renamedFrom: from.name } : {}) });
		}

		const wasRoutes = before.routes.get(filePath) ?? [];
		const nowRoutes = current.routes.get(filePath) ?? [];
		const wasKeys = new Set(wasRoutes.map(routeKey));
		const nowKeys = new Set(nowRoutes.map(routeKey));
		const goneRoutes = wasRoutes.filter(item => !nowKeys.has(routeKey(item)));
		const newRoutes = nowRoutes.filter(item => !wasKeys.has(routeKey(item)));
		const usedRoutes = new Set<PublicRoute>();
		for (const gone of goneRoutes) {
			const byHandler = gone.handler ? newRoutes.find(item => !usedRoutes.has(item) && item.handler === gone.handler) : undefined;
			const onlyPair = !byHandler && goneRoutes.length === 1 && newRoutes.length === 1 && newRoutes[0].method === gone.method ? newRoutes[0] : undefined;
			const match = byHandler ?? onlyPair;
			if (match) {
				usedRoutes.add(match);
			}
			diff.removedRoutes.push({ ...gone, path: filePath, ...(match ? { renamedTo: `${match.method} ${match.route}` } : {}) });
		}
		for (const item of newRoutes) {
			const from = diff.removedRoutes.find(gone => gone.path === filePath && gone.renamedTo === `${item.method} ${item.route}`);
			diff.addedRoutes.push({ ...item, path: filePath, ...(from ? { renamedFrom: `${from.method} ${from.route}` } : {}) });
		}
	}
	return diff;
}

// ---------------------------------------------------------------------------------------------------------------
// Searching the docs
// ---------------------------------------------------------------------------------------------------------------

/** `/users/:id`, `/users/{id}`, `/users/<int:id>` and `/users/${id}` all become `/users/{}`; no trailing slash. */
export function normalizeRoute(route: string): string {
	const trimmed = route.trim().replace(/[?#].*$/, '');
	const normalized = trimmed
		.split('/')
		.map(segment => (/^(?::[\w-]+|\{[^}]*\}|<[^>]*>|\$\{[^}]*\}|\[[^\]]*\]|\*+)$/.test(segment) ? '{}' : segment))
		.join('/')
		.replace(/\/{2,}/g, '/')
		.replace(/\/$/, '');
	return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

interface DocIndex {
	files: number;
	words: Map<string, Array<DocMention & { code: boolean }>>;
	routes: Map<string, DocMention[]>;
}

const WORD = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const ROUTE_TOKEN = /(?<![A-Za-z0-9_.:])\/[A-Za-z0-9_\-.{}:<>$*[\]/]*[A-Za-z0-9_}>\]*]/g;

export function indexDocs(docs: readonly DocFile[]): DocIndex {
	const words = new Map<string, Array<DocMention & { code: boolean }>>();
	const routes = new Map<string, DocMention[]>();
	for (const doc of docs) {
		const isOpenApi = OPENAPI_FILE.test(doc.path);
		let fenced = false;
		const lines = doc.text.split('\n');
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index];
			if (/^\s*(?:```|~~~)/.test(line)) {
				fenced = !fenced;
			}
			const trimmed = line.trim().slice(0, 240);
			// Inline code spans of this line, as [start, end) ranges.
			const spans: Array<[number, number]> = [];
			for (const match of line.matchAll(/`[^`\n]+`/g)) {
				spans.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
			}
			for (const match of line.matchAll(WORD)) {
				const start = match.index ?? 0;
				const word = match[0];
				const code = fenced || isOpenApi || spans.some(([from, to]) => start >= from && start < to) || line[start + word.length] === '(';
				const list = words.get(word) ?? [];
				if (list.length < MAX_MENTIONS * 3) {
					list.push({ path: doc.path, line: index + 1, text: trimmed, code });
					words.set(word, list);
				}
			}
			for (const match of line.matchAll(ROUTE_TOKEN)) {
				const normalized = normalizeRoute(match[0]);
				if (normalized.length < 2) {
					continue;
				}
				const list = routes.get(normalized) ?? [];
				if (list.length < MAX_MENTIONS) {
					list.push({ path: doc.path, line: index + 1, text: trimmed });
					routes.set(normalized, list);
				}
			}
		}
	}
	return { files: docs.length, words, routes };
}

function isDistinctName(name: string): boolean {
	if (AMBIGUOUS_NAMES.has(name.toLowerCase())) {
		return false;
	}
	return name.length >= DISTINCT_NAME_LENGTH || /_/.test(name) || /[a-z][A-Z]/.test(name);
}

/** Where the docs mention a symbol name. Ambiguous names count only when written as code. */
export function symbolMentions(docs: DocIndex, name: string): DocMention[] {
	const found = docs.words.get(name) ?? [];
	const distinct = isDistinctName(name);
	return found.filter(item => distinct || item.code).slice(0, MAX_MENTIONS).map(item => ({ path: item.path, line: item.line, text: item.text }));
}

/** Where the docs mention a route. A documented path that ends with the route counts (a mount prefix may be in front). */
export function routeMentions(docs: DocIndex, route: string): DocMention[] {
	const wanted = normalizeRoute(route);
	if (wanted === '/' || wanted.length < 3) {
		return [];
	}
	const out: DocMention[] = [];
	for (const [token, mentions] of docs.routes) {
		// `wanted` starts with a slash, so an `endsWith` match is always on a segment boundary.
		if (token === wanted || token.endsWith(wanted)) {
			out.push(...mentions);
		}
		if (out.length >= MAX_MENTIONS) {
			break;
		}
	}
	return out.slice(0, MAX_MENTIONS);
}

function readDocs(ctx: DocsSyncContext): DocFile[] {
	if (ctx.docs) {
		return ctx.docs;
	}
	const rows = ctx.intel.rows<{ path: string }>(
		`SELECT path FROM files WHERE lower(path) LIKE '%.md' OR lower(path) LIKE '%.mdx' OR lower(path) LIKE '%.rst' OR lower(path) LIKE '%.adoc' OR lower(path) LIKE '%.markdown'
		   OR lower(path) LIKE '%openapi%' OR lower(path) LIKE '%swagger%' ORDER BY length(path), path`,
	);
	const docs: DocFile[] = [];
	const root = path.resolve(ctx.root);
	for (const row of rows) {
		if (docs.length >= MAX_DOC_FILES) {
			break;
		}
		const segments = row.path.split('/');
		if (segments.some(segment => SKIPPED_DOC_DIRS.has(segment)) || HISTORY_DOC.test(row.path)) {
			continue;
		}
		if (!DOC_FILE.test(row.path) && !OPENAPI_FILE.test(row.path)) {
			continue;
		}
		try {
			const full = path.resolve(root, row.path);
			if (!full.startsWith(root + path.sep)) {
				continue;
			}
			const text = readFileSync(full, 'utf8');
			docs.push({ path: row.path, text: text.slice(0, MAX_DOC_CHARS) });
		} catch {
			// A doc that is in the index but gone from disk is skipped.
		}
	}
	return docs;
}

// ---------------------------------------------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------------------------------------------

function stillExported(intel: CodeIntel, name: string): boolean {
	return intel.rows<{ n: number }>(`SELECT 1 AS n FROM symbols WHERE name = ? AND kind NOT IN ('component-ref', 'env-key', 'relation') LIMIT 1`, name).length > 0;
}

/** Exported names of the rest of the repository that the docs mention: do the docs describe this repository's API at all? */
function documentedSymbolCount(intel: CodeIntel, docs: DocIndex): number {
	let count = 0;
	const names = new Set<string>();
	for (const row of intel.rows<{ name: string }>(`SELECT name FROM symbols WHERE exported = 1 AND parent = '' AND length(name) >= ${DISTINCT_NAME_LENGTH} LIMIT 6000`)) {
		if (isDistinctName(row.name)) {
			names.add(row.name);
		}
	}
	for (const name of names) {
		if (symbolMentions(docs, name).length > 0) {
			count++;
			if (count >= MIN_DOCUMENTED_SYMBOLS) {
				break;
			}
		}
	}
	return count;
}

function documentedRouteCount(intel: CodeIntel, docs: DocIndex): number {
	let count = 0;
	for (const endpoint of intel.endpoints({ limit: 400 })) {
		if (routeMentions(docs, endpoint.route).length > 0) {
			count++;
			if (count >= 1) {
				break;
			}
		}
	}
	return count;
}

export function checkDocsSync(ctx: DocsSyncContext, changedPaths: readonly string[]): DocsSyncReport {
	const paths = [...new Set(changedPaths.map(normalizePathText).filter(Boolean))];
	const notes: string[] = [];
	if (paths.length === 0) {
		return { basis: 'current-only', stale: [], undocumented: [], added: [], removed: [], renamed: [], docFilesScanned: 0, notes: ['Pass the files you changed in "paths".'] };
	}
	const before = ctx.before ?? apiBaselineFor(ctx.root);
	const current = captureApiSnapshot(ctx.intel, paths);
	const docs = indexDocs(readDocs(ctx));
	const report: DocsSyncReport = { basis: before ? 'compared' : 'current-only', stale: [], undocumented: [], added: [], removed: [], renamed: [], docFilesScanned: docs.files, notes };
	if (docs.files === 0) {
		notes.push('No README, docs or OpenAPI files are indexed, so there is nothing to keep in sync.');
		return report;
	}
	const documentsSymbols = documentedSymbolCount(ctx.intel, docs) >= MIN_DOCUMENTED_SYMBOLS;
	const documentsRoutes = documentedRouteCount(ctx.intel, docs) >= 1;
	const liveRoutes = new Set(ctx.intel.endpoints({ limit: 5000 }).map(item => `${item.method} ${normalizeRoute(item.route)}`));

	if (before) {
		const diff = diffApi(before, current, paths);
		for (const gone of diff.removedSymbols) {
			if (!gone.renamedTo && stillExported(ctx.intel, gone.name)) {
				continue;
			}
			if (gone.renamedTo) {
				report.renamed.push({ from: gone.name, to: gone.renamedTo });
			} else {
				report.removed.push(gone.name);
			}
			const mentions = symbolMentions(docs, gone.name);
			if (mentions.length > 0) {
				report.stale.push({ kind: 'symbol', name: gone.name, change: gone.renamedTo ? 'renamed' : 'removed', newName: gone.renamedTo, source: gone.path, docs: mentions });
			}
		}
		for (const gone of diff.removedRoutes) {
			const label = `${gone.method} ${gone.route}`;
			if (!gone.renamedTo && liveRoutes.has(`${gone.method} ${normalizeRoute(gone.route)}`)) {
				continue;
			}
			if (gone.renamedTo) {
				report.renamed.push({ from: label, to: gone.renamedTo });
			} else {
				report.removed.push(label);
			}
			const mentions = routeMentions(docs, gone.route);
			if (mentions.length > 0) {
				report.stale.push({ kind: 'route', name: label, change: gone.renamedTo ? 'renamed' : 'removed', newName: gone.renamedTo, source: gone.path, docs: mentions });
			}
		}
		for (const item of diff.addedSymbols) {
			report.added.push(item.name);
			if (documentsSymbols && symbolMentions(docs, item.name).length === 0 && !stillDocumentedUnderOldName(docs, item.renamedFrom)) {
				report.undocumented.push({ kind: 'symbol', name: item.name, path: item.path, line: item.line, status: item.renamedFrom ? 'renamed' : 'added' });
			}
		}
		for (const item of diff.addedRoutes) {
			report.added.push(`${item.method} ${item.route}`);
			if (documentsRoutes && routeMentions(docs, item.route).length === 0) {
				report.undocumented.push({ kind: 'route', name: `${item.method} ${item.route}`, path: item.path, line: item.line, status: item.renamedFrom ? 'renamed' : 'added' });
			}
		}
		if (!documentsSymbols && diff.addedSymbols.length > 0) {
			notes.push('The docs do not mention this repository\'s exported symbols, so new symbols are not flagged as undocumented.');
		}
		if (!documentsRoutes && diff.addedRoutes.length > 0) {
			notes.push('The docs do not list this repository\'s HTTP routes, so new routes are not flagged as undocumented.');
		}
		const ageSeconds = Math.round((Date.now() - before.capturedAt) / 1000);
		if (report.added.length + report.removed.length + report.renamed.length === 0) {
			notes.push(`No public symbol or route change in the given files since the snapshot taken ${ageSeconds}s ago.`);
		}
	} else {
		notes.push('No earlier snapshot of the public API exists, so removed and renamed items cannot be detected; listing public items of the given files that no doc mentions.');
		for (const [filePath, symbols] of current.symbols) {
			for (const item of symbols) {
				if (documentsSymbols && symbolMentions(docs, item.name).length === 0) {
					report.undocumented.push({ kind: 'symbol', name: item.name, path: filePath, line: item.line, status: 'public' });
				}
			}
		}
		for (const [filePath, routes] of current.routes) {
			for (const item of routes) {
				if (documentsRoutes && routeMentions(docs, item.route).length === 0) {
					report.undocumented.push({ kind: 'route', name: `${item.method} ${item.route}`, path: filePath, line: item.line, status: 'public' });
				}
			}
		}
	}
	report.stale = report.stale.slice(0, MAX_ITEMS);
	report.undocumented = report.undocumented.slice(0, MAX_ITEMS);
	return report;
}

function stillDocumentedUnderOldName(docs: DocIndex, oldName: string | undefined): boolean {
	// A rename whose old name is still in the docs is reported as stale; it is not "undocumented" as well.
	return oldName !== undefined && symbolMentions(docs, oldName).length > 0;
}

/** For the tool and the gates: does the report say anything the agent must act on? */
export function docsSyncHasFindings(report: DocsSyncReport): boolean {
	return report.stale.length > 0 || report.undocumented.length > 0;
}

