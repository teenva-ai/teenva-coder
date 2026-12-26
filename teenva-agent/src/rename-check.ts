import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Stale-reference check after a rename (6.3.F3).
 *
 * The model renames a symbol, fixes the callers it remembers, and says it is done. A caller it never opened still
 * uses the old name. This module infers renamed identifiers from the edits of a turn, scans the workspace for
 * whole-word uses of the old name that remain, and builds one concrete nudge that lists them. Everything here is
 * pure except `readWorkspaceFiles`, so the detector and the scanner are unit-tested on strings.
 *
 * It is deliberately conservative. A missed rename costs nothing new, while a false block wastes a turn: the old
 * name must be a real identifier, be declared by one of the edits, and be absent from the text that replaced it;
 * comments, strings, prose files and files that declare the same name themselves are never reported.
 */

export type DeclKind = 'function' | 'method' | 'class' | 'type' | 'value' | 'property';

/** One edit: the text it removed and the text that took its place. `path` is the file when the tool names one. */
export interface EditRecord {
	path?: string;
	before: string;
	after: string;
}

export interface DetectedRename {
	from: string;
	to: string;
	kind: DeclKind;
	/** Files whose edits declared the rename. */
	paths: string[];
	/** A non-exported const, let or var: its uses can only be in the file that declares it. */
	local: boolean;
}

export interface StaleHit {
	name: string;
	to: string;
	/** Path as the scanned file list names it (relative to `root` when a root is given). */
	file: string;
	line: number;
	text: string;
}

const MAX_EDITS = 400;
const MAX_EDIT_TEXT = 40_000;

/** Words that are valid identifiers but too generic to treat as "a renamed symbol". */
const COMMON_WORDS = new Set([
	'data', 'value', 'values', 'result', 'results', 'item', 'items', 'index', 'name', 'names', 'type', 'types', 'error', 'errors', 'text', 'file', 'files',
	'path', 'paths', 'list', 'temp', 'tmp', 'args', 'arg', 'self', 'main', 'init', 'test', 'tests', 'run', 'get', 'set', 'key', 'keys', 'map', 'obj', 'res', 'req',
	'ctx', 'num', 'str', 'arr', 'val', 'vals', 'count', 'total', 'size', 'len', 'length', 'node', 'next', 'prev', 'cur', 'current', 'event', 'events', 'options',
	'option', 'opts', 'config', 'state', 'props', 'params', 'param', 'input', 'output', 'start', 'end', 'min', 'max', 'sum', 'age', 'url', 'uri', 'msg', 'message',
	'user', 'users', 'info', 'log', 'logger', 'handler', 'callback', 'cb', 'fn', 'func', 'flag', 'mode', 'status', 'level', 'line', 'lines', 'row', 'rows', 'col',
	'cols', 'page', 'pages', 'size', 'time', 'date', 'now', 'out', 'ret', 'retval', 'buf', 'buffer', 'stream', 'child', 'children', 'parent', 'root', 'base',
	'default', 'main', 'setup', 'update', 'create', 'delete', 'remove', 'add', 'load', 'save', 'open', 'close', 'read', 'write', 'parse', 'build', 'render',
	'process', 'handle', 'call', 'apply', 'send', 'emit', 'push', 'pop', 'then', 'catch', 'finally', 'all', 'any', 'one', 'two', 'ok', 'done', 'cache',
]);

const KEYWORDS = new Set([
	'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export',
	'extends', 'false', 'final', 'finally', 'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
	'of', 'override', 'package', 'private', 'protected', 'public', 'readonly', 'return', 'set', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
	'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield', 'def', 'elif', 'except', 'lambda', 'pass', 'raise', 'self', 'none', 'not', 'and', 'or', 'is',
	'global', 'nonlocal', 'print', 'fn', 'fun', 'func', 'val', 'mut', 'impl', 'trait', 'struct', 'mod', 'use', 'pub', 'where', 'match', 'loop', 'unsafe', 'select',
	'go', 'defer', 'chan', 'range', 'goto', 'fallthrough', 'namespace', 'module', 'declare', 'object', 'record', 'sealed', 'internal', 'virtual', 'extern',
	'synchronized', 'throws', 'volatile', 'transient', 'native', 'int', 'long', 'short', 'byte', 'char', 'float', 'double', 'boolean', 'string', 'number', 'bool',
	'any', 'never', 'unknown', 'symbol', 'bigint', 'keyof', 'infer', 'is', 'asserts', 'satisfies', 'accessor', 'constructor', 'operator', 'inline', 'suspend',
]);

const IDENT = /[A-Za-z_$][\w$]*/g;

function identifiers(text: string): Set<string> {
	return new Set(text.match(IDENT) ?? []);
}

/** True when the name is specific enough to follow across a workspace. */
export function isTrackableIdentifier(name: string, kind?: DeclKind): boolean {
	if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
		return false;
	}
	const letters = name.replace(/[^A-Za-z]/g, '');
	if (name.length < ((kind === 'method' || kind === 'property') ? 4 : 3) || letters.length < 3) {
		return false;
	}
	const lower = name.toLowerCase();
	return !KEYWORDS.has(lower) && !COMMON_WORDS.has(lower);
}

// ---------------------------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------------------------

interface Decl {
	name: string;
	kind: DeclKind;
	exported: boolean;
	/** Same declaration line with the name replaced, so two renames of one declaration compare equal. */
	skeleton: string;
}

const FUNCTION_DECL = /^\s*((?:(?:export|default|declare|public|pub(?:\([^)]*\))?|private|protected|internal|static|final|abstract|async|unsafe|extern|suspend|inline|override|open|const)\s+)*)(?:function\*?|fn|func|fun)\s+(?:\([^)]*\)\s*)?(?:<[^>]*>\s*)?([A-Za-z_$][\w$]*)/;
const PY_DECL = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/;
const CLASS_DECL = /^\s*((?:(?:export|default|declare|public|private|protected|internal|static|final|abstract|sealed|open|data|partial|pub(?:\([^)]*\))?)\s+)*)(class|interface|enum|struct|trait|record|protocol|type)\s+([A-Za-z_$][\w$]*)(.*)$/;
const VALUE_DECL = /^\s*((?:(?:export|default|declare|pub(?:\([^)]*\))?|static|private|public|protected|internal|const)\s+)*)(?:const|let|var|val|static)\s+(?:mut\s+)?([A-Za-z_$][\w$]*)\s*(?=[=:;,]|$)/;
const TS_METHOD = /^\s*((?:(?:public|private|protected|static|readonly|abstract|override|async|get|set)\s+)*)\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\([^()'"`]*\)[^;={}()]*\{\s*$/;
const JAVA_METHOD = /^\s*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|override|virtual|open|suspend|inline|async|unsafe|extern|sealed|partial|readonly|new)\s+)+(?:[\w<>[\],.?*&:]+\s+)+([A-Za-z_]\w*)\s*\(/;
const PROPERTY_DECL = /^\s*((?:(?:public|private|protected|static|readonly|declare|override|abstract)\s+)+)([A-Za-z_$][\w$]*)\s*[?!]?\s*[:=;]/;

function skeletonOf(line: string, name: string): string {
	const cut = line.replace(/\{.*$/, '').replace(/\s+/g, ' ').trim().slice(0, 140);
	return cut.replace(new RegExp(`(?<![\\w$])${escapeRegex(name)}(?![\\w$])`), '\u00a7');
}

/** Declarations found line by line in a snippet. Public for tests. */
export function parseDecls(text: string): Decl[] {
	const found: Decl[] = [];
	for (const line of text.split('\n')) {
		const decl = parseDeclLine(line);
		if (decl) {
			found.push(decl);
		}
	}
	return found;
}

function parseDeclLine(line: string): Decl | undefined {
	if (line.length > 400) {
		return undefined;
	}
	let match = PY_DECL.exec(line);
	if (match) {
		const [, indent, word, name] = match;
		const kind: DeclKind = word === 'class' ? 'class' : indent!.length > 0 ? 'method' : 'function';
		return { name: name!, kind, exported: indent!.length === 0 && !name!.startsWith('_'), skeleton: skeletonOf(line, name!) };
	}
	match = FUNCTION_DECL.exec(line);
	if (match) {
		const name = match[2]!;
		const upperGo = /^\s*func\b/.test(line) && /^[A-Z]/.test(name);
		return { name, kind: /^\s*func\s+\(/.test(line) ? 'method' : 'function', exported: /\b(?:export|pub|public)\b/.test(match[1]!) || upperGo, skeleton: skeletonOf(line, name) };
	}
	match = CLASS_DECL.exec(line);
	if (match) {
		const [, modifiers, word, name, rest] = match;
		// `type` is also a plain word in prose and a property name. It declares something only before `=`, `<` or a body.
		if (word === 'type' && !/^\s*(?:=|<|\{|struct\b|interface\b)/.test(rest ?? '')) {
			return undefined;
		}
		return { name: name!, kind: word === 'type' ? 'type' : 'class', exported: /\b(?:export|pub|public)\b/.test(modifiers!), skeleton: skeletonOf(line, name!) };
	}
	match = VALUE_DECL.exec(line);
	if (match) {
		return { name: match[2]!, kind: 'value', exported: /\b(?:export|pub|public)\b/.test(match[1]!), skeleton: skeletonOf(line, match[2]!) };
	}
	match = TS_METHOD.exec(line);
	if (match && !KEYWORDS.has(match[2]!.toLowerCase().replace(/^\$/, '')) && (match[1]!.trim().length > 0 || /^\s+/.test(line))) {
		const name = match[2]!;
		if (!['if', 'for', 'while', 'switch', 'catch', 'function', 'with', 'return', 'else', 'do', 'try'].includes(name)) {
			return { name, kind: 'method', exported: /\bpublic\b/.test(match[1]!), skeleton: skeletonOf(line, name) };
		}
	}
	match = JAVA_METHOD.exec(line);
	if (match && !/\b(?:if|for|while|switch|return|new|else|catch)\b\s*\(/.test(line)) {
		return { name: match[1]!, kind: 'method', exported: /\bpublic\b/.test(line), skeleton: skeletonOf(line, match[1]!) };
	}
	match = PROPERTY_DECL.exec(line);
	if (match && !KEYWORDS.has(match[2]!.toLowerCase())) {
		return { name: match[2]!, kind: 'property', exported: /\bpublic\b/.test(match[1]!), skeleton: skeletonOf(line, match[2]!) };
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Detecting renames from edits
// ---------------------------------------------------------------------------------------------------------------

const GROUP: Record<DeclKind, string> = { function: 'call', method: 'call', class: 'type', type: 'type', value: 'value', property: 'property' };
const TRIVIAL_PARTS = new Set(['get', 'set', 'is', 'has', 'new', 'the', 'and', 'for', 'old', 'tmp', 'temp', 'impl', 'base', 'util', 'utils', 'helper']);

function nameParts(name: string): string[] {
	return name
		.replace(/([a-z\d])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.split(/[\s_$]+/)
		.map(part => part.toLowerCase())
		.filter(part => part.length >= 3 && !TRIVIAL_PARTS.has(part));
}

function casing(name: string): string {
	if (/^[A-Z][A-Z\d_]+$/.test(name)) {
		return 'CONST';
	}
	if (name.includes('_')) {
		return 'snake';
	}
	return /^[A-Z]/.test(name) ? 'Pascal' : 'camel';
}

function editDistance(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		let diagonal = row[0]!;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const above = row[j]!;
			row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
			diagonal = above;
		}
	}
	return row[b.length]!;
}

/** How likely `to` replaces `from`. Needs 3 or more to count. Same declaration shape is the strongest evidence. */
function pairScore(from: Decl, to: Decl, aligned: boolean): number {
	let score = 0;
	if (from.skeleton === to.skeleton) {
		score += 3;
	}
	const shared = nameParts(to.name).some(part => nameParts(from.name).includes(part));
	if (shared) {
		score += 2;
	}
	if (casing(from.name) === casing(to.name)) {
		score += 1;
	}
	const longest = Math.max(from.name.length, to.name.length);
	if (1 - editDistance(from.name.toLowerCase(), to.name.toLowerCase()) / longest >= 0.5) {
		score += 1;
	}
	if (aligned) {
		score += 1;
	}
	return score;
}

interface RawRename {
	from: string;
	to: string;
	kind: DeclKind;
	exported: boolean;
	path?: string;
	editIndex: number;
}

function renamesInEdit(edit: EditRecord, editIndex: number): RawRename[] {
	if (edit.before === edit.after || edit.before.length === 0) {
		return [];
	}
	const beforeIds = identifiers(edit.before);
	const afterIds = identifiers(edit.after);
	const removed = dedupeDecls(parseDecls(edit.before).filter(decl => !afterIds.has(decl.name) && isTrackableIdentifier(decl.name, decl.kind)));
	const added = dedupeDecls(parseDecls(edit.after).filter(decl => !beforeIds.has(decl.name)));
	const found: RawRename[] = [];
	const taken = new Set<Decl>();
	for (const from of removed) {
		const addedGroup = added.filter(decl => GROUP[decl.kind] === GROUP[from.kind]);
		const removedGroup = removed.filter(decl => GROUP[decl.kind] === GROUP[from.kind]);
		const equalCounts = addedGroup.length === removedGroup.length;
		const scored = addedGroup
			.filter(to => !taken.has(to))
			.map(to => ({ to, score: pairScore(from, to, equalCounts && removedGroup.indexOf(from) === addedGroup.indexOf(to)) }))
			.sort((a, b) => b.score - a.score);
		const best = scored[0];
		if (!best || best.score < 3 || (scored[1] && scored[1].score === best.score)) {
			continue;
		}
		taken.add(best.to);
		found.push({ from: from.name, to: best.to.name, kind: from.kind, exported: from.exported || best.to.exported, path: edit.path, editIndex });
	}
	return found;
}

function dedupeDecls(decls: Decl[]): Decl[] {
	const seen = new Set<string>();
	return decls.filter(decl => (seen.has(decl.name) ? false : (seen.add(decl.name), true)));
}

/**
 * Identifiers that the edits renamed, oldest edit first. A rename needs one edit that declares the old name and puts a
 * similar declaration of another name in its place. Chains (`a` to `b` to `c`) collapse, a name that a later edit
 * declares again (an alias) is not a rename, and a rename that is undone is dropped.
 */
export function detectRenames(edits: readonly EditRecord[]): DetectedRename[] {
	const raws: RawRename[] = [];
	const redeclared: Array<{ name: string; editIndex: number }> = [];
	edits.forEach((edit, index) => {
		raws.push(...renamesInEdit(edit, index));
		for (const decl of parseDecls(edit.after)) {
			redeclared.push({ name: decl.name, editIndex: index });
		}
	});
	const byFrom = new Map<string, RawRename[]>();
	for (const raw of raws) {
		// A rename that a later edit reverses (a to b, then b to a) leaves nothing to chase.
		if (raws.some(other => other.editIndex > raw.editIndex && other.from === raw.to && other.to === raw.from)
			|| raws.some(other => other.editIndex < raw.editIndex && other.from === raw.to && other.to === raw.from)) {
			continue;
		}
		if (redeclared.some(item => item.name === raw.from && item.editIndex > raw.editIndex)) {
			continue;
		}
		byFrom.set(raw.from, [...(byFrom.get(raw.from) ?? []), raw]);
	}
	const result = new Map<string, DetectedRename>();
	for (const [from, list] of byFrom) {
		let to = list[list.length - 1]!.to;
		const seen = new Set([from]);
		while (byFrom.has(to) && !seen.has(to)) {
			seen.add(to);
			to = byFrom.get(to)!.slice(-1)[0]!.to;
		}
		if (to === from || seen.has(to)) {
			continue;
		}
		const paths = [...new Set(list.map(raw => raw.path).filter((item): item is string => typeof item === 'string'))];
		result.set(from, {
			from,
			to,
			kind: list[0]!.kind,
			paths,
			local: list.every(raw => raw.kind === 'value' && !raw.exported),
		});
	}
	return [...result.values()];
}

// ---------------------------------------------------------------------------------------------------------------
// Edits from tool calls and patches
// ---------------------------------------------------------------------------------------------------------------

function str(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

/** A unified diff or an apply_patch body, as one edit per run of removed and added lines. */
export function editsFromPatch(patch: string): EditRecord[] {
	const edits: EditRecord[] = [];
	let file: string | undefined;
	let removed: string[] = [];
	let added: string[] = [];
	const flush = () => {
		if (removed.length > 0) {
			edits.push({ path: file, before: removed.join('\n'), after: added.join('\n') });
		}
		removed = [];
		added = [];
	};
	const lines = patch.split('\n');
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;
		const header = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$/.exec(line) ?? /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(line);
		if (header && (line.startsWith('***') || (lines[index - 1]?.startsWith('--- ') ?? false))) {
			flush();
			file = header[1];
			continue;
		}
		if (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) {
			flush();
			continue;
		}
		if (line.startsWith('-')) {
			removed.push(line.slice(1));
		} else if (line.startsWith('+')) {
			added.push(line.slice(1));
		} else {
			flush();
		}
	}
	flush();
	return edits;
}

/**
 * The text each edit tool call removed and added. `name` is the canonical tool name. Tools that carry no old text
 * (create_file, insert_edit_into_file) give nothing, because a rename cannot be told from an addition there.
 */
export function editsFromToolCall(name: string, input: Record<string, unknown>): EditRecord[] {
	if (name === 'apply_patch') {
		return editsFromPatch(str(input.input) ?? '');
	}
	const out: EditRecord[] = [];
	const pick = (record: Record<string, unknown>, fallbackPath?: string) => {
		const before = str(record.oldString) ?? str(record.old_string) ?? str(record.old);
		const after = str(record.newString) ?? str(record.new_string) ?? str(record.new);
		if (before !== undefined && after !== undefined) {
			out.push({ path: str(record.filePath) ?? str(record.path) ?? fallbackPath, before: before.slice(0, MAX_EDIT_TEXT), after: after.slice(0, MAX_EDIT_TEXT) });
		}
	};
	if (name === 'replace_string_in_file' || name === 'multi_replace_string_in_file' || name === 'edit') {
		pick(input);
		for (const key of ['replacements', 'edits']) {
			const list = input[key];
			if (Array.isArray(list)) {
				for (const item of list) {
					if (item && typeof item === 'object') {
						pick(item as Record<string, unknown>, str(input.filePath) ?? str(input.path));
					}
				}
			}
		}
	}
	return out;
}

/** Renames named in a unified diff of the turn. */
export function renamesFromDiff(diff: string): DetectedRename[] {
	return detectRenames(editsFromPatch(diff));
}

// ---------------------------------------------------------------------------------------------------------------
// Ledger: what a turn edited, and which of its renames were already pointed out
// ---------------------------------------------------------------------------------------------------------------

function samePath(a: string, b: string): boolean {
	const left = path.normalize(a);
	const right = path.normalize(b);
	return left === right || left.endsWith(path.sep + right) || right.endsWith(path.sep + left);
}

export class RenameLedger {
	private readonly edits: EditRecord[] = [];
	private readonly touched = new Set<string>();
	private readonly hinted = new Set<string>();

	/** Feed one successful edit tool call. `canonicalName` is the canonical tool name, `targets` the files it wrote. */
	record(canonicalName: string, input: Record<string, unknown>, targets: readonly string[] = []): void {
		for (const target of targets) {
			this.touched.add(target);
		}
		for (const edit of editsFromToolCall(canonicalName, input)) {
			if (this.edits.length < MAX_EDITS) {
				this.edits.push(edit);
			}
		}
	}

	get renames(): DetectedRename[] {
		return detectRenames(this.edits);
	}

	/** The edits so far, oldest first. */
	get all(): readonly EditRecord[] {
		return this.edits;
	}

	get touchedPaths(): string[] {
		return [...this.touched];
	}

	get editCount(): number {
		return this.edits.length;
	}

	/** Renames not yet announced to the model. Each is announced once. */
	takeNewRenames(): DetectedRename[] {
		const fresh = this.renames.filter(rename => !this.hinted.has(`${rename.from}>${rename.to}`));
		for (const rename of fresh) {
			this.hinted.add(`${rename.from}>${rename.to}`);
		}
		return fresh;
	}

	overlaps(paths: readonly string[]): boolean {
		return paths.some(file => [...this.touched].some(known => samePath(known, file)));
	}
}

const published: RenameLedger[] = [];
const MAX_PUBLISHED = 24;

/**
 * Lets the editor's task_complete gate find the ledger of the turn that is finishing. The loop and the gate do not
 * share an object, so the gate picks the newest ledger that edited one of the files the turn touched.
 */
export function publishRenameLedger(ledger: RenameLedger): void {
	if (!published.includes(ledger)) {
		published.push(ledger);
		if (published.length > MAX_PUBLISHED) {
			published.shift();
		}
	}
}

export function publishedLedgerFor(touched: readonly string[]): RenameLedger | undefined {
	for (let index = published.length - 1; index >= 0; index--) {
		const ledger = published[index]!;
		if (ledger.editCount > 0 && ledger.overlaps(touched)) {
			return ledger;
		}
	}
	return undefined;
}

/** Drops every published ledger. Tests call it between cases. */
export function resetPublishedLedgers(): void {
	published.length = 0;
}

/** A line for the tool result right after an edit that renames a declaration. */
export function renameHint(renames: readonly DetectedRename[]): string {
	const list = renames.map(rename => `\`${rename.from}\` to \`${rename.to}\``).join(', ');
	return `Note: this change renames ${list}. Other uses are not updated for you. Search for the old name and update every use before you finish.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------------------------------------------

export const SCAN_SKIP_DIRS = new Set([
	'node_modules', '.git', '.hg', '.svn', 'out', 'dist', 'build', 'target', 'coverage', '.next', '.nuxt', '.turbo', '.cache', '.venv', 'venv', '__pycache__',
	'.tox', '.gradle', '.idea', '.vscode-test', 'vendor', '.tmp', '.teenva',
]);
const SKIP_EXTENSIONS = new Set([
	'.md', '.mdx', '.txt', '.rst', '.adoc', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.svg', '.pdf', '.zip', '.gz', '.tgz', '.tar', '.jar', '.class',
	'.exe', '.dll', '.so', '.dylib', '.wasm', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.mov', '.lock', '.map', '.snap', '.csv', '.tsv',
]);
const SKIP_NAMES = /^(?:\.gitignore|\.gitattributes|\.npmignore|\.dockerignore|changelog|changes|history|news|license|licence|notice|authors|contributors|migrat\w*|release[-_. ]?notes?|upgrad\w*|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)(?:\.|$)/i;
export const SCAN_MAX_FILE_BYTES = 512 * 1024;

/** True when a path is worth scanning: not build output, not prose, not a changelog, not binary. */
export function isScannablePath(file: string): boolean {
	const segments = file.split(/[\\/]+/);
	if (segments.slice(0, -1).some(segment => SCAN_SKIP_DIRS.has(segment))) {
		return false;
	}
	const base = segments[segments.length - 1] ?? '';
	if (SKIP_NAMES.test(base) || /\.min\.(?:js|css)$/i.test(base)) {
		return false;
	}
	return !SKIP_EXTENSIONS.has(path.extname(base).toLowerCase());
}

const HASH_COMMENT = new Set(['.py', '.rb', '.sh', '.bash', '.zsh', '.yml', '.yaml', '.toml', '.r', '.pl', '.ex', '.exs', '.cfg', '.ini', '.conf', '.mk', '.tf']);

/** The lines of a file with comments and string contents blanked, so only code can match. Line count is unchanged. */
export function codeLines(content: string, file: string): string[] {
	const ext = path.extname(file).toLowerCase();
	const hash = HASH_COMMENT.has(ext) || /^(?:dockerfile|makefile)$/i.test(path.basename(file));
	const slash = !HASH_COMMENT.has(ext);
	let out = '';
	let mode: 'code' | 'block' | 'tpl' | 'triple' | 'sq' | 'dq' = 'code';
	let triple = '';
	/** Open `${` expressions inside template literals: braces opened in each, innermost last. */
	const exprs: number[] = [];
	const blank = (ch: string) => (ch === '\n' ? '\n' : ' ');
	let i = 0;
	while (i < content.length) {
		const ch = content[i]!;
		const next = content[i + 1];
		if (ch === '\n') {
			// A single or double quote never continues onto the next line, so a regex holding a quote cannot leak.
			if (mode === 'sq' || mode === 'dq') {
				mode = 'code';
			}
			out += '\n';
			i++;
			continue;
		}
		if (mode === 'block') {
			if (ch === '*' && next === '/') {
				mode = 'code';
				out += '  ';
				i += 2;
			} else {
				out += ' ';
				i++;
			}
			continue;
		}
		if (mode === 'triple') {
			if (content.startsWith(triple, i)) {
				mode = 'code';
				out += '   ';
				i += 3;
			} else {
				out += ' ';
				i++;
			}
			continue;
		}
		if (mode === 'sq' || mode === 'dq' || mode === 'tpl') {
			const end = mode === 'sq' ? "'" : mode === 'dq' ? '"' : '`';
			if (ch === '\\') {
				out += ' ' + (next === undefined ? '' : blank(next));
				i += 2;
			} else if (ch === end) {
				mode = 'code';
				out += ' ';
				i++;
			} else if (mode === 'tpl' && ch === '$' && next === '{') {
				exprs.push(0);
				mode = 'code';
				out += '  ';
				i += 2;
			} else {
				out += ' ';
				i++;
			}
			continue;
		}
		// Code.
		if (exprs.length > 0) {
			if (ch === '{') {
				exprs[exprs.length - 1]!++;
			} else if (ch === '}') {
				if (exprs[exprs.length - 1] === 0) {
					exprs.pop();
					mode = 'tpl';
					out += ' ';
					i++;
					continue;
				}
				exprs[exprs.length - 1]!--;
			}
		}
		if ((slash && ch === '/' && next === '/') || (hash && ch === '#')) {
			while (i < content.length && content[i] !== '\n') {
				out += ' ';
				i++;
			}
			continue;
		}
		if (slash && ch === '/' && next === '*') {
			mode = 'block';
			out += '  ';
			i += 2;
			continue;
		}
		if (hash && (content.startsWith('"""', i) || content.startsWith("'''", i))) {
			mode = 'triple';
			triple = content.slice(i, i + 3);
			out += '   ';
			i += 3;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			mode = ch === '"' ? 'dq' : ch === "'" ? 'sq' : 'tpl';
			out += ' ';
			i++;
			continue;
		}
		out += ch;
		i++;
	}
	return out.split('\n');
}

function escapeRegex(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wordPattern(name: string): RegExp {
	return new RegExp(`(?<![\\w$])${escapeRegex(name)}(?![\\w$])`);
}

function exportsName(content: string, name: string): boolean {
	const word = escapeRegex(name);
	return new RegExp(`\\bexport\\b[^\\n]*(?<![\\w$])${word}(?![\\w$])|module\\.exports|\\bexports\\.${word}\\b`).test(content);
}

export interface ScanFile {
	path: string;
	content: string;
}

export interface ScanOptions {
	/** Workspace root. Absolute paths under it are reported relative to it. */
	root?: string;
	/** Stop after this many hits in total. Default 200. */
	maxHits?: number;
}

function displayPath(file: string, root: string | undefined): string {
	if (root && path.isAbsolute(file)) {
		const relative = path.relative(root, file);
		if (!relative.startsWith('..')) {
			return relative.split(path.sep).join('/');
		}
	}
	return file.split(path.sep).join('/');
}

/** True when one of the edited files still declares the old name: an alias the model kept. */
function keepsAlias(rename: DetectedRename, files: readonly ScanFile[]): boolean {
	const exportedAs = new RegExp(`\\bas\\s+${escapeRegex(rename.from)}\\b`);
	return files.some(file => codeLines(file.content, file.path).some(line => parseDeclLine(line)?.name === rename.from || exportedAs.test(line)));
}

/**
 * Whole-word uses of each renamed identifier that are still in code. A hit in a comment, a string, a prose or lock
 * file, or in a file that declares the same name itself (another class with its own method of that name) is not
 * reported. A name that one of the edited files still declares is an alias the model kept, so it is not reported at all.
 */
export function scanStaleReferences(renames: readonly DetectedRename[], files: Iterable<ScanFile>, options: ScanOptions = {}): StaleHit[] {
	if (renames.length === 0) {
		return [];
	}
	const all = [...files];
	const maxHits = options.maxHits ?? 200;
	const hits: StaleHit[] = [];
	const edited = (rename: DetectedRename, file: string) => rename.paths.some(known => samePath(known, file));
	const active: Array<{ rename: DetectedRename; pattern: RegExp; fileOnly: boolean }> = [];
	for (const rename of renames) {
		const declFiles = all.filter(file => edited(rename, file.path));
		if (keepsAlias(rename, declFiles)) {
			continue;
		}
		const fileOnly = rename.local && !declFiles.some(file => exportsName(file.content, rename.to));
		active.push({ rename, pattern: wordPattern(rename.from), fileOnly });
	}
	for (const file of all) {
		if (hits.length >= maxHits) {
			break;
		}
		if (!isScannablePath(file.path) || file.content.length > SCAN_MAX_FILE_BYTES || file.content.includes('\u0000')) {
			continue;
		}
		const candidates = active.filter(item => file.content.includes(item.rename.from) && (!item.fileOnly || edited(item.rename, file.path)));
		if (candidates.length === 0) {
			continue;
		}
		const code = codeLines(file.content, file.path);
		const raw = file.content.split('\n');
		for (const { rename, pattern } of candidates) {
			const matches = code.map((line, index) => (pattern.test(line) ? index : -1)).filter(index => index >= 0);
			if (matches.length === 0) {
				continue;
			}
			const own = !edited(rename, file.path) && code.some(line => parseDeclLine(line)?.name === rename.from);
			if (own) {
				continue;
			}
			for (const index of matches) {
				if (hits.length >= maxHits) {
					break;
				}
				if (/deprecated|backward|compat/i.test(`${raw[index - 1] ?? ''}\n${raw[index] ?? ''}`)) {
					continue;
				}
				hits.push({ name: rename.from, to: rename.to, file: displayPath(file.path, options.root), line: index + 1, text: (raw[index] ?? '').trim().slice(0, 120) });
			}
		}
	}
	return hits;
}

// ---------------------------------------------------------------------------------------------------------------
// Names built from pieces
// ---------------------------------------------------------------------------------------------------------------

/** A string that is one name with holes in it: `on${event}`, f'to_{unit}', "get#{Name}", 'to_%s' % unit, 'to_' + unit. */
const BUILT_NAMES: ReadonlyArray<{ find: RegExp; hole: RegExp }> = [
	{ find: /`((?:\w|\$\{[^{}`]+\})+)`/g, hole: /\$\{[^{}`]+\}/ },
	{ find: /(?:\b[fF][rR]?|\$)(?:"((?:\w|\{[^{}"]+\})+)"|'((?:\w|\{[^{}']+\})+)')/g, hole: /\{[^{}]+\}/ },
	{ find: /"((?:\w|#\{[^{}"]+\})+)"/g, hole: /#\{[^{}]+\}/ },
	{ find: /["']((?:\w|\{\w*\})+)["']\s*\.format\b/g, hole: /\{\w*\}/ },
	{ find: /["']((?:\w|%[sv])+)["']\s*[%,]/g, hole: /%[sv]/ },
];
const NAME_THEN_VALUE = /["'](\w+)["']\s*(?:\+|\.\.)\s*[\w$(]/g;
const VALUE_THEN_NAME = /[\w$)\]]\s*(?:\+|\.\.)\s*["'](\w+)["']/g;

/** Python reaches a name that is built at run time only through one of these. Without one the string is an id, a column or a message. */
const PYTHON_LOOKUP = /\b(?:getattr|setattr|hasattr|delattr|globals|locals|vars|attrgetter|methodcaller|import_module|__dict__|__getattribute__)\b/;
/** Test names and database columns look like built names and hardly ever are. */
const NO_BUILT_NAMES = /(?:^|\/)(?:tests?|__tests__|migrations)\/|(?:\.(?:test|spec)\.\w+|_test\.\w+|(?:^|\/)test_[^/]*)$/i;
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;

function language(file: string): string {
	return SCRIPT_FILE.test(file) ? 'script' : path.extname(file).toLowerCase();
}

/** The fixed parts of every name that a line builds. A hole sits between two parts; an empty part is an open end. */
function builtNames(line: string): string[][] {
	const found: string[][] = [];
	for (const { find, hole } of BUILT_NAMES) {
		for (const match of line.matchAll(find)) {
			const parts = (match[1] ?? match[2] ?? '').split(hole);
			if (parts.length > 1) {
				// Two holes next to each other are one hole.
				found.push(parts.filter((part, index) => part !== '' || index === 0 || index === parts.length - 1));
			}
		}
	}
	found.push(...[...line.matchAll(NAME_THEN_VALUE)].map(match => [match[1]!, '']));
	found.push(...[...line.matchAll(VALUE_THEN_NAME)].map(match => ['', match[1]!]));
	return found;
}

/** True when filling the holes can give `name`. A hole has to start and end where a word of the name does. */
function canBuild(parts: readonly string[], name: string): boolean {
	if (parts.join('').replace(/[^A-Za-z]/g, '').length < 2) {
		return false;
	}
	const pattern = parts.map((part, index) => {
		const start = index === 0 || part === '' ? '' : '(?:(?<=_)|(?=[A-Z_]))';
		const end = index === parts.length - 1 ? '' : part === '' ? '\\w+' : '(?:(?<=[_\\d])|(?=[A-Z_]))\\w+';
		return `${start}${escapeRegex(part)}${end}`;
	}).join('');
	return new RegExp(`^${pattern}$`).test(name);
}

/**
 * Lines that build a name from pieces and can still produce the old one. A search for the old name does not find them.
 * A line that is part of an edit is left out, because the model had it in front of it.
 */
export function scanBuiltNames(renames: readonly DetectedRename[], files: Iterable<ScanFile>, edits: readonly EditRecord[] = [], options: ScanOptions = {}): StaleHit[] {
	const all = [...files];
	const active = renames.filter(rename => !rename.local && !keepsAlias(rename, all.filter(file => rename.paths.some(known => samePath(known, file.path)))));
	if (active.length === 0) {
		return [];
	}
	const edited = new Set(edits.filter(edit => edit.before !== edit.after).flatMap(edit => edit.after.split('\n').map(line => line.trim())));
	const maxHits = options.maxHits ?? 200;
	const hits: StaleHit[] = [];
	for (const file of all) {
		if (!isScannablePath(file.path) || file.content.length > SCAN_MAX_FILE_BYTES || file.content.includes('\u0000')) {
			continue;
		}
		const shown = displayPath(file.path, options.root);
		const here = language(shown);
		const possible = active.filter(rename => rename.paths.length === 0 || rename.paths.some(known => language(known) === here));
		if (possible.length === 0 || NO_BUILT_NAMES.test(shown) || (here === '.py' && !PYTHON_LOOKUP.test(file.content))) {
			continue;
		}
		for (const [index, raw] of file.content.split('\n').entries()) {
			const text = raw.trim();
			if (raw.length > 400 || !/["'`]/.test(raw) || /^(?:\/\/|\/?\*|#)/.test(text) || edited.has(text)) {
				continue;
			}
			const built = builtNames(raw);
			const rename = built.length > 0 ? possible.find(item => built.some(parts => canBuild(parts, item.from))) : undefined;
			if (rename) {
				hits.push({ name: rename.from, to: rename.to, file: shown, line: index + 1, text: text.slice(0, 120) });
				if (hits.length >= maxHits) {
					return hits;
				}
			}
		}
	}
	return hits;
}

// ---------------------------------------------------------------------------------------------------------------
// Acknowledgement and the nudge
// ---------------------------------------------------------------------------------------------------------------

const ACK_WORDS = /\b(?:intentional(?:ly)?|on purpose|deliberate(?:ly)?|kept|keep|keeping|retain(?:ed|ing)?|preserv(?:ed|ing)|backwards?[- ]compat\w*|compat\w*|deprecated|alias(?:ed)?|legacy|migration|left as|unchanged)\b/i;

/**
 * True when one line of the texts names `name` and says it was kept on purpose. "Renamed `name` to x, logic unchanged"
 * and "no `name` remains" say the opposite, so a mention of that kind does not count.
 */
export function acknowledgedKept(name: string, texts: ReadonlyArray<string | undefined>): boolean {
	const word = wordPattern(name);
	const plain = `(?<![\\w$])${escapeRegex(name)}(?![\\w$])`;
	const gone = new RegExp(`${plain}[^\\w\\n]{0,3}\\s*(?:to\\b|into\\b|→|[-=]>)|\\b(?:no|without|zero|removed?|replaced?)\\b[^,;:]*?${plain}`, 'gi');
	for (const text of texts) {
		for (const part of (text ?? '').split(/\n|(?<=[.!?])\s+/)) {
			if (ACK_WORDS.test(part) && word.test(part.replace(gone, ' '))) {
				return true;
			}
		}
	}
	return false;
}

export const MAX_LISTED_HITS = 10;

/** The refusal text: what was renamed, where the old name remains, and the two ways forward. */
export function staleReferenceNudge(hits: readonly StaleHit[]): string {
	const names = [...new Set(hits.map(hit => hit.name))];
	const heads = names.map(name => `\`${name}\` (renamed to \`${hits.find(hit => hit.name === name)!.to}\`)`).join(', ');
	const listed = hits.slice(0, MAX_LISTED_HITS).map(hit => `- ${hit.file}:${hit.line}: ${hit.text}`).join('\n');
	const more = hits.length > MAX_LISTED_HITS ? `\n...and ${hits.length - MAX_LISTED_HITS} more` : '';
	return `You renamed ${heads}, but the old name is still used in ${hits.length} place${hits.length === 1 ? '' : 's'}:\n${listed}${more}\nUpdate each of them to the new name. If one is kept on purpose (a deprecated alias, a migration note), say so in your final answer, for example "kept on purpose: ${names[0]}". Then finish.`;
}

/** What to say about lines that build the old name. They may be fine, so the model is asked to check them. */
export function builtNameNudge(hits: readonly StaleHit[]): string {
	const names = [...new Set(hits.map(hit => hit.name))];
	const heads = names.map(name => `\`${name}\` (renamed to \`${hits.find(hit => hit.name === name)!.to}\`)`).join(', ');
	const listed = hits.slice(0, MAX_LISTED_HITS).map(hit => `- ${hit.file}:${hit.line}: ${hit.text}`).join('\n');
	const more = hits.length > MAX_LISTED_HITS ? `\n...and ${hits.length - MAX_LISTED_HITS} more` : '';
	return `You renamed ${heads}. ${hits.length === 1 ? 'This line builds' : 'These lines build'} a name from pieces and may still ask for the old one, which a search for the full name does not find:\n${listed}${more}\nWork out which names each line can build. If one of them is the old name, fix it so that everything that worked before still works. If not, leave the line as it is. Then finish.`;
}

export function staleReferenceWarning(hits: readonly StaleHit[]): string {
	const names = [...new Set(hits.map(hit => hit.name))].map(name => `\`${name}\``).join(', ');
	const where = hits.slice(0, 3).map(hit => `${hit.file}:${hit.line}`).join(', ');
	return `rename check: ${names} still appears in ${hits.length} place${hits.length === 1 ? '' : 's'} (${where}${hits.length > 3 ? ', ...' : ''}) and was not updated or acknowledged`;
}

export interface StaleCheckInput {
	renames: readonly DetectedRename[];
	/** The workspace's files, read on demand so a turn with no rename never walks the disk. */
	files: () => Promise<Iterable<ScanFile>>;
	root?: string;
	/** The final answer and the assistant's earlier text, where "kept on purpose" is looked for. */
	texts?: ReadonlyArray<string | undefined>;
	/** The edits of the turn. A line in one of them that builds a name was already looked at. */
	edits?: readonly EditRecord[];
}

export interface StaleCheckResult {
	/** Send this back to the model. Set at most once per guard. */
	nudge?: string;
	/** The model was asked already. The finish goes through with this note. */
	warning?: string;
	hits: StaleHit[];
}

/** Refuses a finish once when renamed names are still used. The second time it only warns. */
export class StaleRenameGuard {
	private asked: boolean;

	/** `warnOnly` is for a caller that cannot remember a turn, so it could not tell a first ask from a second. */
	constructor(options: { warnOnly?: boolean } = {}) {
		this.asked = options.warnOnly === true;
	}

	get hasAsked(): boolean {
		return this.asked;
	}

	async check(input: StaleCheckInput): Promise<StaleCheckResult> {
		const renames = input.renames.filter(rename => !acknowledgedKept(rename.from, input.texts ?? []));
		// A line that builds the old name breaks whatever the texts say. Only a real alias helps, and the scan looks for one.
		const scanBuilt = !this.asked && input.renames.length > 0;
		if (renames.length === 0 && !scanBuilt) {
			return { hits: [] };
		}
		let hits: StaleHit[];
		let built: StaleHit[] = [];
		try {
			const files = [...await input.files()];
			hits = scanStaleReferences(renames, files, { root: input.root });
			if (scanBuilt) {
				built = scanBuiltNames(input.renames, files, input.edits, { root: input.root });
			}
		} catch {
			// A scan that fails is advice that could not be given. It never stops the finish.
			return { hits: [] };
		}
		if (hits.length === 0 && built.length === 0) {
			return { hits };
		}
		if (this.asked) {
			return { hits, warning: staleReferenceWarning(hits) };
		}
		this.asked = true;
		return { hits, nudge: [...(hits.length > 0 ? [staleReferenceNudge(hits)] : []), ...(built.length > 0 ? [builtNameNudge(built)] : [])].join('\n\n') };
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a workspace from disk
// ---------------------------------------------------------------------------------------------------------------

export interface ReadFilesOptions {
	maxFiles?: number;
	maxTotalBytes?: number;
	timeoutMs?: number;
	/** Text to use instead of the disk, for example the unsaved buffer of an open editor. Keyed by absolute path. */
	overrides?: ReadonlyMap<string, string>;
}

/** Bounded walk with the agent's ignore rules: build output and vendored folders, binaries, large files. */
export async function readWorkspaceFiles(root: string, options: ReadFilesOptions = {}): Promise<ScanFile[]> {
	const maxFiles = options.maxFiles ?? 5000;
	const maxTotal = options.maxTotalBytes ?? 48 * 1024 * 1024;
	const deadline = Date.now() + (options.timeoutMs ?? 5000);
	const found: ScanFile[] = [];
	let total = 0;
	const skipDirs = new Set(SCAN_SKIP_DIRS);
	try {
		for (const line of (await readFile(path.join(root, '.gitignore'), 'utf8')).split('\n')) {
			const entry = line.trim().replace(/^\/+|\/+$/g, '');
			if (entry && !entry.startsWith('#') && !entry.startsWith('!') && !/[*?[\]/]/.test(entry) && line.trim().endsWith('/')) {
				skipDirs.add(entry);
			}
		}
	} catch {
		// No .gitignore. The built-in list still applies.
	}
	const walk = async (directory: string): Promise<void> => {
		if (found.length >= maxFiles || total >= maxTotal || Date.now() > deadline) {
			return;
		}
		let entries;
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (found.length >= maxFiles || total >= maxTotal || Date.now() > deadline) {
				return;
			}
			const full = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				if (!skipDirs.has(entry.name)) {
					await walk(full);
				}
				continue;
			}
			if (!entry.isFile() || !isScannablePath(full)) {
				continue;
			}
			try {
				const override = options.overrides?.get(full);
				if (override === undefined && (await stat(full)).size > SCAN_MAX_FILE_BYTES) {
					continue;
				}
				const content = override ?? await readFile(full, 'utf8');
				if (content.length > SCAN_MAX_FILE_BYTES || content.slice(0, 4096).includes('\u0000')) {
					continue;
				}
				total += content.length;
				found.push({ path: full, content });
			} catch {
				continue;
			}
		}
	};
	await walk(root);
	return found;
}
