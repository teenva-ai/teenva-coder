/**
 * Offline context expansion for the retrieval pipeline: what to read besides the lines that matched.
 *
 *  - 3.10.F2  `composeParentBody`: the whole enclosing symbol, or a bounded view of it when it is large.
 *  - 3.13.F2  `conventionCandidates`: tests for a source file, the source for a test, siblings and the barrel.
 *  - 3.4.F2   `heritageNeighbors`, `callNeighbors`: base classes, subclasses, callers and callees.
 *
 * Everything reads the index (the `files` and `symbols` tables, `CodeIntel`) or plain strings. No git, no
 * process, no network, so a user with any third-party model gets the same expansion as a signed-in one.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { CodeIntel } from './intel-queries.ts';
import type { CodeIndexHit } from './store.ts';

// ---------------------------------------------------------------------------------------------------------------
// Parent bodies (3.10.F2)
// ---------------------------------------------------------------------------------------------------------------

/** A parent up to this many lines is returned whole. A larger one gets a bounded view. */
export const PARENT_BODY_MAX_LINES = 120;
/** Lines around the matched child kept when the parent is too large. */
const CHILD_WINDOW_LINES = 40;
const CHILD_CONTEXT_LINES = 3;
const SIBLING_SIGNATURE_LIMIT = 12;
const PARENT_BODY_MAX_CHARS = 16_000;

export interface ParentBodyInput {
	parent: { name: string; kind: string; startLine: number; endLine: number; signature: string };
	/** The matched child, so a large parent can show the code around it. */
	child?: { startLine: number; endLine: number; text?: string };
	/** The whole file, one entry per line (entry 0 is line 1), when the source is available. */
	sourceLines?: readonly string[];
	/** Text of the parent's first chunk, used when the source is not available. */
	fallbackText?: string;
	/** Direct members of the parent other than the child. */
	siblings: ReadonlyArray<{ name: string; kind: string; startLine: number; signature: string }>;
	maxLines?: number;
}

export interface ParentBody {
	text: string;
	/** True when the text is a bounded view and not the whole parent. */
	partial: boolean;
}

export function composeParentBody(input: ParentBodyInput): ParentBody {
	const { parent, child, sourceLines, siblings } = input;
	const maxLines = input.maxLines ?? PARENT_BODY_MAX_LINES;
	const span = Math.max(1, parent.endLine - parent.startLine + 1);
	const signature = parent.signature || sourceLines?.[parent.startLine - 1]?.trim() || `${parent.kind} ${parent.name}`;
	if (span <= maxLines) {
		if (sourceLines && sourceLines.length >= parent.endLine) {
			return { text: capChars(sourceLines.slice(parent.startLine - 1, parent.endLine).join('\n')), partial: false };
		}
		if (input.fallbackText) {
			return { text: capChars(input.fallbackText), partial: false };
		}
		return { text: signature, partial: true };
	}

	const parts: string[] = [signature];
	if (sourceLines && child && sourceLines.length >= parent.endLine) {
		const from = Math.max(parent.startLine + 1, child.startLine - CHILD_CONTEXT_LINES);
		const to = Math.min(parent.endLine, Math.max(child.endLine, child.startLine) + CHILD_CONTEXT_LINES, from + CHILD_WINDOW_LINES - 1);
		if (from > parent.startLine + 1) {
			parts.push(`… (${from - parent.startLine - 1} lines omitted)`);
		}
		parts.push(sourceLines.slice(from - 1, to).join('\n'));
		if (to < parent.endLine) {
			parts.push(`… (${parent.endLine - to} lines omitted)`);
		}
	} else if (child?.text) {
		parts.push('…', child.text.split('\n').slice(0, CHILD_WINDOW_LINES).join('\n'), '…');
	} else if (input.fallbackText) {
		parts.push(input.fallbackText.split('\n').slice(1, CHILD_WINDOW_LINES).join('\n'), '…');
	}
	const members = siblings
		.filter(sibling => !child || sibling.startLine < child.startLine || sibling.startLine > child.endLine)
		.slice(0, SIBLING_SIGNATURE_LIMIT);
	if (members.length > 0) {
		parts.push(`// other members of ${parent.name}:`);
		for (const member of members) {
			parts.push(`  L${member.startLine} ${member.signature || `${member.kind} ${member.name}`}`);
		}
	}
	return { text: capChars(parts.join('\n')), partial: true };
}

function capChars(text: string): string {
	return text.length <= PARENT_BODY_MAX_CHARS ? text : `${text.slice(0, PARENT_BODY_MAX_CHARS)}\n…`;
}

// ---------------------------------------------------------------------------------------------------------------
// Convention based related files (3.13.F2)
// ---------------------------------------------------------------------------------------------------------------

export interface PathCatalog {
	has(filePath: string): boolean;
	/** Every indexed path whose last segment is exactly `name`. */
	byBasename(name: string): readonly string[];
	/** Every indexed path directly inside `dir` (`''` for the workspace root). */
	inDir(dir: string): readonly string[];
}

export function buildPathCatalog(paths: Iterable<string>): PathCatalog {
	const all = new Set<string>();
	const names = new Map<string, string[]>();
	const dirs = new Map<string, string[]>();
	for (const raw of paths) {
		const filePath = raw.replace(/\\/g, '/');
		if (all.has(filePath)) {
			continue;
		}
		all.add(filePath);
		const { dir, base } = splitPath(filePath);
		(names.get(base) ?? names.set(base, []).get(base)!).push(filePath);
		(dirs.get(dir) ?? dirs.set(dir, []).get(dir)!).push(filePath);
	}
	return {
		has: filePath => all.has(filePath),
		byBasename: name => names.get(name) ?? [],
		inDir: dir => dirs.get(dir) ?? [],
	};
}

export interface RelatedCandidate {
	path: string;
	reason: string;
	kind: 'test' | 'source' | 'barrel' | 'sibling';
	/** Multiplier on the seed hit's score. Below the 0.75 of the first import hop, so import neighbors rank first. */
	weight: number;
}

const JS_EXTS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'];
const TEST_DIRS = new Set(['__tests__', 'tests', 'test', 'spec', 'specs', '__test__']);
const BARREL_NAMES = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.mjs', '__init__.py', 'mod.rs'];
const GENERIC_MODULES = new Set(['index', 'main', 'utils', 'util', 'types', 'type', 'test', 'tests', 'spec', 'app', 'mod', 'init', 'common', 'constants', 'config']);

interface PathParts {
	dir: string;
	base: string;
	/** Base name without its last extension. */
	stem: string;
	ext: string;
}

export function splitPath(filePath: string): PathParts {
	const normalized = filePath.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	const dir = slash >= 0 ? normalized.slice(0, slash) : '';
	const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
	const dot = base.lastIndexOf('.');
	return dot > 0 ? { dir, base, stem: base.slice(0, dot), ext: base.slice(dot + 1) } : { dir, base, stem: base, ext: '' };
}

/** Whether a path is a test file, and the name of the module it tests when the name says so. */
export function classifyTest(filePath: string): { isTest: boolean; subject?: string } {
	const { dir, base, stem, ext } = splitPath(filePath);
	let match = /^(.+)\.(?:test|spec)$/.exec(stem);
	if (match) {
		return { isTest: true, subject: match[1] };
	}
	if (ext === 'py' || ext === 'go' || ext === 'rb') {
		match = /^test_(.+)$/.exec(stem) ?? /^(.+)_(?:test|tests|spec)$/.exec(stem);
		if (match) {
			return { isTest: true, subject: match[1] };
		}
	}
	match = /^(.+[a-z0-9])(?:Tests?|Spec|IT)$/.exec(stem);
	if (match && ['java', 'kt', 'cs', 'php', 'swift', 'scala'].includes(ext)) {
		return { isTest: true, subject: match[1] };
	}
	if (dir.split('/').some(segment => TEST_DIRS.has(segment)) && base) {
		return { isTest: true, subject: stem };
	}
	return { isTest: false };
}

function testNameVariants(stem: string, ext: string): string[] {
	const names: string[] = [];
	const jsFamily = JS_EXTS.includes(ext);
	if (jsFamily) {
		for (const e of [ext, ...JS_EXTS.filter(item => item !== ext)]) {
			names.push(`${stem}.test.${e}`, `${stem}.spec.${e}`);
		}
	} else if (ext === 'py') {
		names.push(`test_${stem}.py`, `${stem}_test.py`);
	} else if (ext === 'go') {
		names.push(`${stem}_test.go`);
	} else if (ext === 'rb') {
		names.push(`${stem}_spec.rb`, `${stem}_test.rb`);
	} else if (['java', 'kt', 'cs', 'php', 'swift', 'scala'].includes(ext)) {
		names.push(`${stem}Test.${ext}`, `${stem}Tests.${ext}`, `${stem}Spec.${ext}`);
	}
	return names;
}

function sourceNameVariants(subject: string, testExt: string): string[] {
	if (JS_EXTS.includes(testExt)) {
		return [testExt, ...JS_EXTS.filter(item => item !== testExt)].map(e => `${subject}.${e}`);
	}
	return [`${subject}.${testExt}`];
}

function segments(dir: string): string[] {
	return dir ? dir.split('/') : [];
}

function commonSuffix(a: readonly string[], b: readonly string[]): number {
	let count = 0;
	while (count < a.length && count < b.length && a[a.length - 1 - count] === b[b.length - 1 - count]) {
		count++;
	}
	return count;
}

function withoutTestSegments(dir: string): string[] {
	return segments(dir).filter(segment => !TEST_DIRS.has(segment));
}

function tokens(stem: string): string[] {
	return stem
		.replace(/([a-z0-9])([A-Z])/g, '$1.$2')
		.split(/[._\-\s]+/)
		.map(token => token.toLowerCase())
		.filter(Boolean);
}

/**
 * Files that belong with `filePath` by naming convention and not by import: its tests (or, for a test, the code
 * under test), the barrel of its folder, and siblings that share the module name. Ordered best first.
 */
export function conventionCandidates(filePath: string, catalog: PathCatalog, limit = 8): RelatedCandidate[] {
	const normalized = filePath.replace(/\\/g, '/');
	const { dir, base, stem, ext } = splitPath(normalized);
	const test = classifyTest(normalized);
	const out: RelatedCandidate[] = [];
	const taken = new Set<string>([normalized]);
	const add = (candidate: RelatedCandidate): void => {
		if (!taken.has(candidate.path)) {
			taken.add(candidate.path);
			out.push(candidate);
		}
	};

	if (test.isTest && test.subject) {
		const names = sourceNameVariants(test.subject, ext);
		const testRoot = withoutTestSegments(dir);
		const ranked: Array<{ path: string; rank: number }> = [];
		for (const name of names) {
			for (const candidate of catalog.byBasename(name)) {
				if (classifyTest(candidate).isTest) {
					continue;
				}
				const candidateDir = splitPath(candidate).dir;
				const sameDir = candidateDir === dir || candidateDir === segments(dir).filter(segment => !TEST_DIRS.has(segment)).join('/');
				const overlap = commonSuffix(testRoot, segments(candidateDir));
				const rank = sameDir ? 3 : testRoot.length > 0 && overlap > 0 ? 2 : testRoot.length === 0 ? 1 : 0;
				ranked.push({ path: candidate, rank: rank + (JS_EXTS.includes(ext) && splitPath(candidate).ext === ext ? 0.5 : 0) });
			}
		}
		const unique = ranked.length === 1 ? ranked.map(item => ({ ...item, rank: Math.max(item.rank, 1) })) : ranked;
		unique.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path));
		for (const item of unique.filter(entry => entry.rank > 0).slice(0, 2)) {
			add({ path: item.path, reason: `tested by ${normalized}`, kind: 'source', weight: 0.6 });
		}
	} else {
		const ranked: Array<{ path: string; rank: number }> = [];
		const sourceRoot = segments(dir);
		const plainNames = JS_EXTS.includes(ext) ? JS_EXTS.map(e => `${stem}.${e}`) : [base];
		for (const name of [...testNameVariants(stem, ext), ...plainNames]) {
			for (const candidate of catalog.byBasename(name)) {
				if (candidate === normalized) {
					continue;
				}
				const candidateDir = splitPath(candidate).dir;
				const inTestDir = segments(candidateDir).some(segment => TEST_DIRS.has(segment));
				const classified = classifyTest(candidate);
				if (!classified.isTest || classified.subject !== stem) {
					continue;
				}
				const sameDir = candidateDir === dir;
				const colocated = candidateDir === `${dir}/__tests__` || candidateDir === `${dir}/tests` || candidateDir === `${dir}/test` || (dir === '' && TEST_DIRS.has(candidateDir));
				if (!sameDir && !colocated && !inTestDir) {
					continue;
				}
				const overlap = commonSuffix(sourceRoot, withoutTestSegments(candidateDir));
				const rank = sameDir || colocated ? 3 : overlap > 0 ? 2 : 1;
				ranked.push({ path: candidate, rank });
			}
		}
		ranked.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path));
		for (const item of ranked.slice(0, 2)) {
			add({ path: item.path, reason: `test of ${normalized}`, kind: 'test', weight: 0.6 });
		}
	}

	if (!test.isTest) {
		const selfIsBarrel = BARREL_NAMES.includes(base);
		if (!selfIsBarrel) {
			for (const name of BARREL_NAMES) {
				const barrel = dir ? `${dir}/${name}` : name;
				if (catalog.has(barrel)) {
					add({ path: barrel, reason: `barrel of ${dir || '.'}, re-exports ${normalized}`, kind: 'barrel', weight: 0.35 });
					break;
				}
			}
			const own = tokens(stem);
			if (own.length > 0 && own[0].length >= 3 && !GENERIC_MODULES.has(own[0])) {
				const siblings: Array<{ path: string; shared: number; sameExt: number }> = [];
				for (const candidate of catalog.inDir(dir)) {
					if (candidate === normalized || BARREL_NAMES.includes(splitPath(candidate).base) || classifyTest(candidate).isTest) {
						continue;
					}
					const other = tokens(splitPath(candidate).stem);
					let shared = 0;
					while (shared < own.length && shared < other.length && own[shared] === other[shared]) {
						shared++;
					}
					if (shared > 0 && own.slice(0, shared).join('').length >= 3) {
						siblings.push({ path: candidate, shared, sameExt: splitPath(candidate).ext === ext ? 1 : 0 });
					}
				}
				siblings.sort((a, b) => b.shared - a.shared || b.sameExt - a.sameExt || a.path.localeCompare(b.path));
				for (const item of siblings.slice(0, 3)) {
					add({ path: item.path, reason: `sibling of ${normalized} (shares module name)`, kind: 'sibling', weight: 0.4 });
				}
			}
		}
	}
	return out.slice(0, limit);
}

/** Cache of the path catalog per open database. Rebuilt only when the set of indexed files changes. */
const catalogCache = new WeakMap<object, { signature: string; catalog: PathCatalog }>();

export function cachedCatalog(db: DatabaseSync): PathCatalog {
	const stat = db.prepare('SELECT count(*) AS c, coalesce(max(rowid), 0) AS m FROM files').get() as { c: number; m: number };
	const signature = `${stat.c}:${stat.m}`;
	const cached = catalogCache.get(db);
	if (cached && cached.signature === signature) {
		return cached.catalog;
	}
	const rows = db.prepare('SELECT path FROM files').all() as Array<{ path: string }>;
	const catalog = buildPathCatalog(rows.map(row => row.path));
	catalogCache.set(db, { signature, catalog });
	return catalog;
}

// ---------------------------------------------------------------------------------------------------------------
// Inheritance and call edges (3.4.F2)
// ---------------------------------------------------------------------------------------------------------------

export interface Heritage {
	extends: string[];
	implements: string[];
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

function stripGenerics(text: string): string {
	let current = text;
	for (let i = 0; i < 6; i++) {
		const next = current.replace(/<[^<>]*>/g, '');
		if (next === current) {
			break;
		}
		current = next;
	}
	return current;
}

function toNames(list: string): string[] {
	const names: string[] = [];
	for (const part of list.split(',')) {
		let name = part.trim().replace(/\(.*$/, '').replace(/^(?:public|private|protected|internal|virtual|abstract|final|sealed|open)\s+/g, '').trim();
		name = name.replace(/\?$/, '');
		const segment = name.split(/::|\./).pop()?.trim() ?? '';
		if (IDENT.test(segment) && segment !== 'object' && segment !== 'Object' && !names.includes(segment)) {
			names.push(segment);
		}
	}
	return names;
}

/**
 * The base types a class-like declaration names in its signature line: `extends`/`implements` (TypeScript, JavaScript,
 * Java, PHP), `class A(B, C)` (Python), `class A < B` (Ruby), `impl Trait for Type` (Rust) and `class A : B, I` (C#,
 * Kotlin, Swift, C++). Returns nothing for a signature that names no base.
 */
export function parseHeritage(signature: string, symbolName = ''): Heritage {
	const result: Heritage = { extends: [], implements: [] };
	const flat = stripGenerics(signature.replace(/\s+/g, ' ').trim());
	if (!flat) {
		return result;
	}
	const rustImpl = /^(?:unsafe\s+)?impl\s+(.+?)\s+for\s+([A-Za-z_]\w*)/.exec(flat);
	if (rustImpl) {
		if (!symbolName || rustImpl[2] === symbolName) {
			result.implements.push(...toNames(rustImpl[1]));
		}
		return result;
	}
	const python = /^(?:async\s+)?class\s+[A-Za-z_]\w*\s*\(([^)]*)\)\s*:?\s*$/.exec(flat);
	if (python) {
		result.extends.push(...toNames(python[1].split(',').filter(part => !part.includes('=')).join(',')));
		return result;
	}
	const keyword = /\bextends\s+(.+?)(?=\s+implements\b|\s+where\b|\s*\{|\s*$)/.exec(flat);
	const impl = /\bimplements\s+(.+?)(?=\s*\{|\s*$)/.exec(flat);
	if (keyword || impl) {
		if (keyword) {
			result.extends.push(...toNames(keyword[1]));
		}
		if (impl) {
			result.implements.push(...toNames(impl[1]));
		}
		return result;
	}
	const ruby = /^class\s+[A-Za-z_]\w*\s*<\s*([A-Za-z_][\w:]*)/.exec(flat);
	if (ruby) {
		result.extends.push(...toNames(ruby[1]));
		return result;
	}
	const colon = /^(?:[a-z]+\s+)*(?:class|struct|interface|record|object|protocol)\s+[A-Za-z_]\w*(?:\s*\([^)]*\))?[^:{=(]*?:\s*(.+?)\s*\{?\s*$/.exec(flat);
	if (colon) {
		const list = colon[1].split(/\s+where\s+/)[0].replace(/\b(?:public|private|protected|virtual)\b/g, '');
		result.extends.push(...toNames(list));
	}
	return result;
}

const CLASS_LIKE = /class|interface|struct|trait|impl|record|protocol|object/i;
const INERT_KINDS = "'component-ref','env-key','relation','table','endpoint','config-key'";

export interface SymbolNeighbor {
	path: string;
	name: string;
	kind: string;
	startLine: number;
	endLine: number;
	signature: string;
	doc: string;
	reason: string;
}

interface SymbolRow {
	path: string;
	name: string;
	kind: string;
	start_line: number;
	end_line: number;
	signature: string;
	doc: string;
}

function toNeighbor(row: SymbolRow, reason: string): SymbolNeighbor {
	return { path: row.path, name: row.name, kind: row.kind, startLine: row.start_line, endLine: row.end_line, signature: row.signature, doc: row.doc, reason };
}

/**
 * Base types and subtypes of the classes around a hit, from the signature column the extractor already fills.
 * `line` selects the class that contains it; without a match the file's classes are used when there are three or fewer.
 */
export function heritageNeighbors(db: DatabaseSync, filePath: string, line?: number, limit = 4): SymbolNeighbor[] {
	const rows = (db.prepare(
		`SELECT path, name, kind, start_line, end_line, signature, doc FROM symbols
		 WHERE path = ? AND signature <> '' AND kind NOT IN (${INERT_KINDS}) ORDER BY start_line LIMIT 400`,
	).all(filePath) as unknown as SymbolRow[]).filter(row => CLASS_LIKE.test(row.kind));
	let classes = line === undefined ? rows : rows.filter(row => row.start_line <= line && row.end_line >= line);
	if (classes.length === 0 && rows.length <= 3) {
		classes = rows;
	}
	const out: SymbolNeighbor[] = [];
	const seen = new Set<string>();
	const push = (neighbor: SymbolNeighbor): void => {
		const key = `${neighbor.path}:${neighbor.startLine}:${neighbor.name}`;
		if (!seen.has(key) && neighbor.path !== filePath) {
			seen.add(key);
			out.push(neighbor);
		}
	};
	const findDefinition = db.prepare(
		`SELECT path, name, kind, start_line, end_line, signature, doc FROM symbols
		 WHERE name = ? AND path <> ? AND kind NOT IN (${INERT_KINDS}) LIMIT 40`,
	);
	const findSubtypes = db.prepare(
		`SELECT path, name, kind, start_line, end_line, signature, doc FROM symbols
		 WHERE signature LIKE ? AND path <> ? AND kind NOT IN (${INERT_KINDS}) LIMIT 80`,
	);
	const dirOf = splitPath(filePath).dir;
	for (const cls of classes.slice(0, 3)) {
		const heritage = parseHeritage(cls.signature, cls.name);
		const bases: Array<{ name: string; verb: 'extends' | 'implements' }> = [
			...heritage.extends.map(name => ({ name, verb: 'extends' as const })),
			...heritage.implements.map(name => ({ name, verb: 'implements' as const })),
		];
		for (const base of bases.slice(0, 4)) {
			const defs = (findDefinition.all(base.name, filePath) as unknown as SymbolRow[])
				.filter(row => row.name === base.name && CLASS_LIKE.test(row.kind))
				.sort((a, b) => Number(splitPath(b.path).dir === dirOf) - Number(splitPath(a.path).dir === dirOf) || a.path.localeCompare(b.path));
			if (defs[0]) {
				push(toNeighbor(defs[0], base.verb === 'extends' ? `base class of ${cls.name} (${cls.name} extends ${base.name})` : `interface implemented by ${cls.name} (${cls.name} implements ${base.name})`));
			}
		}
		const subtypes = (findSubtypes.all(`%${cls.name}%`, filePath) as unknown as SymbolRow[])
			.filter(row => CLASS_LIKE.test(row.kind))
			.map(row => ({ row, heritage: parseHeritage(row.signature, row.name) }))
			.filter(item => item.heritage.extends.includes(cls.name) || item.heritage.implements.includes(cls.name))
			.sort((a, b) => a.row.path.localeCompare(b.row.path) || a.row.start_line - b.row.start_line);
		for (const item of subtypes.slice(0, 3)) {
			push(toNeighbor(item.row, item.heritage.implements.includes(cls.name) ? `implements ${cls.name} (${item.row.name} implements ${cls.name})` : `subclass of ${cls.name} (${item.row.name} extends ${cls.name})`));
		}
	}
	return out.slice(0, limit);
}

/** Definitions a function calls and the functions that call it, in other files, from the call refs the index already holds. */
export function callNeighbors(db: DatabaseSync, intel: CodeIntel, filePath: string, symbol: string, limit = 4): SymbolNeighbor[] {
	if (!IDENT.test(symbol)) {
		return [];
	}
	const defined = db.prepare('SELECT kind FROM symbols WHERE path = ? AND name = ? ORDER BY start_line LIMIT 1').get(filePath, symbol) as { kind: string } | undefined;
	if (!defined) {
		return [];
	}
	// What a use of a function is called, and what a use of a type or a value is called.
	const verb = /function|method|func|def|fn|constructor|lexical|arrow/i.test(defined.kind) ? 'calls' : 'uses';
	const detail = db.prepare(
		'SELECT path, name, kind, start_line, end_line, signature, doc FROM symbols WHERE path = ? AND name = ? AND start_line = ? LIMIT 1',
	);
	const out: SymbolNeighbor[] = [];
	const seen = new Set<string>();
	const push = (path: string, name: string, kind: string, startLine: number, reason: string): void => {
		const key = `${path}:${startLine}:${name}`;
		if (seen.has(key) || path === filePath) {
			return;
		}
		seen.add(key);
		const row = detail.get(path, name, startLine) as unknown as SymbolRow | undefined;
		out.push(row ? toNeighbor(row, reason) : { path, name, kind, startLine, endLine: startLine, signature: '', doc: '', reason });
	};
	try {
		for (const callee of intel.callees(symbol, filePath, 12)) {
			push(callee.path, callee.name, callee.kind, callee.startLine, `called by ${symbol}`);
		}
		for (const caller of intel.callers(symbol, filePath, 12)) {
			if (caller.callerKind) {
				push(caller.path, caller.caller, caller.callerKind, caller.callerLine, `${verb} ${symbol}`);
			}
		}
	} catch {
		return out.slice(0, limit);
	}
	return out.slice(0, limit);
}

// ---------------------------------------------------------------------------------------------------------------
// Orchestration for `expandRelated`
// ---------------------------------------------------------------------------------------------------------------

/** Hits added on top of the import hops. Small on purpose: import neighbors stay first. */
export const STRUCTURAL_BUDGET = 6;
const STRUCTURAL_PER_SEED = 3;
const STRUCTURAL_SEEDS = 4;

function hitKey(hit: { path: string; startLine: number; symbol: string }): string {
	return `${hit.path}:${hit.startLine}:${hit.symbol}`;
}

function describeFile(db: DatabaseSync, filePath: string): { startLine: number; text: string } {
	const rows = db.prepare(
		`SELECT name, kind, start_line, signature FROM symbols
		 WHERE path = ? AND parent = '' AND kind NOT IN (${INERT_KINDS}) ORDER BY start_line LIMIT 8`,
	).all(filePath) as Array<{ name: string; kind: string; start_line: number; signature: string }>;
	return {
		startLine: rows[0]?.start_line ?? 1,
		text: rows.map(row => row.signature || `${row.kind} ${row.name}`).join('\n'),
	};
}

interface Planned {
	path: string;
	fileLevel: boolean;
	make: () => CodeIndexHit;
}

/**
 * Tests, source under test, base classes, subclasses, callers, callees, barrel and siblings of the top hits, as `related`
 * hits scored below the import hops. At most `budget` hits in all and three per seed file, taking one of each kind in turn
 * so a file full of siblings cannot crowd out its test or its base class.
 */
export function collectStructuralRelated(
	db: DatabaseSync,
	intel: CodeIntel,
	hits: readonly CodeIndexHit[],
	takenPaths: ReadonlySet<string>,
	budget = STRUCTURAL_BUDGET,
): CodeIndexHit[] {
	if (budget <= 0 || hits.length === 0) {
		return [];
	}
	const out: CodeIndexHit[] = [];
	const paths = new Set(takenPaths);
	const keys = new Set(hits.map(hitKey));
	const catalog = cachedCatalog(db);
	const seeds: CodeIndexHit[] = [];
	const seedPaths = new Set<string>();
	for (const hit of hits) {
		if (hit.lane !== 'related' && !seedPaths.has(hit.path)) {
			seedPaths.add(hit.path);
			seeds.push(hit);
			if (seeds.length >= STRUCTURAL_SEEDS) {
				break;
			}
		}
	}
	for (const seed of seeds) {
		if (out.length >= budget) {
			break;
		}
		const fileHit = (candidate: RelatedCandidate): Planned => ({
			path: candidate.path,
			fileLevel: true,
			make: () => {
				const outline = describeFile(db, candidate.path);
				return {
					path: candidate.path,
					symbol: candidate.path,
					startLine: outline.startLine,
					text: `${candidate.reason}\n${outline.text}`.trim(),
					lane: 'related',
					score: seed.score * candidate.weight,
					reason: candidate.reason,
				};
			},
		});
		const symbolHit = (neighbor: SymbolNeighbor, weight: number): Planned => ({
			path: neighbor.path,
			fileLevel: false,
			make: () => ({
				path: neighbor.path,
				symbol: neighbor.name,
				startLine: neighbor.startLine,
				endLine: neighbor.endLine,
				text: [neighbor.doc, neighbor.signature || `${neighbor.kind} ${neighbor.name}`].filter(Boolean).join('\n'),
				lane: 'related',
				score: seed.score * weight,
				reason: neighbor.reason,
			}),
		});
		const candidates = conventionCandidates(seed.path, catalog);
		const seedIsSymbol = seed.lane !== 'path' && seed.lane !== 'graph' && !seed.symbol.includes('/') && !seed.symbol.includes('#');
		const inherited = safe(() => heritageNeighbors(db, seed.path, seed.lane === 'path' ? undefined : seed.startLine));
		const inheritedKeys = new Set(inherited.map(item => `${item.path}:${item.startLine}:${item.name}`));
		const called = seedIsSymbol
			? safe(() => callNeighbors(db, intel, seed.path, seed.symbol)).filter(item => !inheritedKeys.has(`${item.path}:${item.startLine}:${item.name}`))
			: [];
		const lists: Planned[][] = [
			candidates.filter(item => item.kind === 'test' || item.kind === 'source').map(fileHit),
			inherited.map(item => symbolHit(item, 0.6)),
			called.map(item => symbolHit(item, 0.5)),
			candidates.filter(item => item.kind === 'barrel' || item.kind === 'sibling').map(fileHit),
		];
		let used = 0;
		for (let round = 0; round < STRUCTURAL_PER_SEED && used < STRUCTURAL_PER_SEED && out.length < budget; round++) {
			for (const list of lists) {
				const next = list[round];
				if (!next || used >= STRUCTURAL_PER_SEED || out.length >= budget) {
					continue;
				}
				const hit = next.make();
				if (hit.path === seed.path || keys.has(hitKey(hit)) || (next.fileLevel && paths.has(hit.path))) {
					continue;
				}
				keys.add(hitKey(hit));
				paths.add(hit.path);
				out.push(hit);
				used++;
			}
		}
	}
	return out;
}

function safe<T>(read: () => T[]): T[] {
	try {
		return read();
	} catch {
		return [];
	}
}

/** Definitions around a name, for `relatedFiles("SomeClass")`: its base types, subtypes, callers and callees. */
export function symbolNeighbors(db: DatabaseSync, intel: CodeIntel, name: string, limit = 8): CodeIndexHit[] {
	if (!IDENT.test(name)) {
		return [];
	}
	const defs = db.prepare(
		`SELECT path, name, kind, start_line, end_line FROM symbols
		 WHERE name = ? COLLATE NOCASE AND kind NOT IN (${INERT_KINDS}) ORDER BY path, start_line LIMIT 4`,
	).all(name) as Array<{ path: string; name: string; kind: string; start_line: number; end_line: number }>;
	const out: CodeIndexHit[] = [];
	const seen = new Set<string>();
	for (const def of defs) {
		const neighbors = [
			...safe(() => heritageNeighbors(db, def.path, def.start_line, limit)),
			...safe(() => callNeighbors(db, intel, def.path, def.name, limit)),
		];
		for (const neighbor of neighbors) {
			const key = `${neighbor.path}:${neighbor.startLine}:${neighbor.name}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			out.push({
				path: neighbor.path,
				symbol: neighbor.name,
				startLine: neighbor.startLine,
				endLine: neighbor.endLine,
				text: [neighbor.doc, neighbor.signature || `${neighbor.kind} ${neighbor.name}`].filter(Boolean).join('\n'),
				lane: 'related',
				score: 65,
				reason: neighbor.reason,
			});
		}
	}
	return out.slice(0, limit);
}
