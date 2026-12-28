import { extractSymbols, languageOf, type ExtractedSymbol } from '../code-index/extract.ts';
import type { AstBlock } from '../code-index/tree-sitter-ast.ts';
import { identifiers, mergeRanges, queryTerms, splitWords, stem, type LineRange } from './text.ts';

export interface TreeNode {
	kind: string;
	name: string;
	start: number;
	end: number;
	signature: string;
	doc: string;
	children: TreeNode[];
	parent?: TreeNode;
}

export interface ImportLine {
	line: number;
	names: string[];
	from: string;
}

export interface FileTree {
	path: string;
	language: string;
	lines: readonly string[];
	root: TreeNode;
	imports: ImportLine[];
	/** False when the file has no structure of its own and was cut into windows. */
	structured: boolean;
}

const WINDOW = 40;
const FUNCTION_KINDS = /function|method|constructor|component|hook|arrow/i;
const SKIPPED_KINDS = new Set(['component-ref', 'env-key', 'relation', 'endpoint']);

function node(kind: string, name: string, start: number, end: number, signature = '', doc = ''): TreeNode {
	return { kind, name, start, end, signature, doc, children: [] };
}

function attach(parent: TreeNode, child: TreeNode): void {
	child.parent = parent;
	parent.children.push(child);
}

function indentOf(line: string): number {
	return line.length - line.trimStart().length;
}

/** Where a declaration that starts at `start` ends, read from braces or indentation. */
function declarationEnd(lines: readonly string[], start: number, limit: number): number {
	const first = lines[start - 1] ?? '';
	const base = indentOf(first);
	let depth = 0;
	let opened = false;
	for (let line = start; line <= limit; line++) {
		const text = lines[line - 1];
		if (line > start && !opened && text.trim() && indentOf(text) <= base && !/^\s*[)\]}>]/.test(text)) {
			return Math.max(start, line - 1);
		}
		for (const char of text.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '')) {
			if (char === '{') {
				depth++;
				opened = true;
			} else if (char === '}') {
				depth--;
			}
		}
		if (opened && depth <= 0) {
			return line;
		}
		if (!opened && line === start && /;\s*$/.test(text)) {
			return line;
		}
	}
	let end = limit;
	while (end > start && !lines[end - 1].trim()) {
		end--;
	}
	return end;
}

function docAbove(lines: readonly string[], start: number): { from: number; doc: string } {
	let from = start;
	while (from > 1 && start - from < 12 && /^\s*(?:\/\/|\/\*|\*|#(?!include)|@)/.test(lines[from - 2])) {
		from--;
	}
	const doc = lines.slice(from - 1, start - 1).map(line => line.replace(/^\s*(?:\/\*+|\*+\/?|\/\/+|#)\s?/, '').replace(/\*\/\s*$/, '').trim()).find(Boolean) ?? '';
	return { from, doc };
}

function symbolNodes(lines: readonly string[], symbols: readonly ExtractedSymbol[]): TreeNode[] {
	const sorted = symbols
		.filter(symbol => !SKIPPED_KINDS.has(symbol.kind) && symbol.startLine >= 1 && symbol.startLine <= lines.length)
		.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
	const out: TreeNode[] = [];
	const seen = new Set<number>();
	for (const [index, symbol] of sorted.entries()) {
		if (seen.has(symbol.startLine)) {
			continue;
		}
		seen.add(symbol.startLine);
		let end = Math.min(lines.length, symbol.endLine);
		if (end <= symbol.startLine) {
			const base = indentOf(lines[symbol.startLine - 1]);
			const next = sorted.slice(index + 1).find(other => other.startLine > symbol.startLine && indentOf(lines[other.startLine - 1]) <= base);
			end = declarationEnd(lines, symbol.startLine, next ? next.startLine - 1 : lines.length);
		}
		const above = docAbove(lines, symbol.startLine);
		const signature = (symbol.signature || lines[symbol.startLine - 1]).replace(/\s+/g, ' ').trim().replace(/\s*[{:]\s*$/, '').slice(0, 200);
		const doc = (symbol.doc || above.doc).split('\n')[0].trim().slice(0, 140);
		out.push(node(symbol.kind, symbol.name, above.from, end, signature, doc));
	}
	return out;
}

function sectionNodes(lines: readonly string[], language: string, file: string): TreeNode[] {
	const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
	const starts: Array<{ line: number; name: string; kind: string }> = [];
	let fence = false;
	for (const [index, line] of lines.entries()) {
		let match: RegExpExecArray | null = null;
		let kind = 'section';
		if (language === 'markdown' || ext === '.mdx' || ext === '.rst') {
			if (/^\s*```/.test(line)) {
				fence = !fence;
			}
			match = fence ? null : /^#{1,4}\s+(.+?)\s*#*$/.exec(line);
		} else if (language === 'yaml' || ext === '.toml' || ext === '.ini' || ext === '.cfg' || ext === '.conf') {
			match = /^\[+([^\]]+)\]+\s*$/.exec(line) ?? /^([A-Za-z0-9_.-]+)\s*[:=]/.exec(line);
			kind = 'key';
		} else if (ext === '.json' || ext === '.jsonc') {
			match = /^(?:\t| {2}| {4})"([^"]+)"\s*:/.exec(line);
			kind = 'key';
		} else if (language === 'sql') {
			match = /^\s*(?:create|alter|insert|update|drop)\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:table|index|view|into|function|trigger|type)?\s*(?:if\s+(?:not\s+)?exists\s+)?([\w."]+)/i.exec(line);
			kind = 'statement';
		} else if (ext === '.css' || ext === '.scss' || ext === '.less') {
			match = /^([^\s@}/][^{]*)\{\s*$/.exec(line);
			kind = 'rule';
		}
		if (match) {
			starts.push({ line: index + 1, name: match[1].trim().slice(0, 80), kind });
		}
	}
	if (ext === '.json' || ext === '.jsonc') {
		const top = Math.min(...starts.map(item => indentOf(lines[item.line - 1])));
		const kept = starts.filter(item => indentOf(lines[item.line - 1]) === top);
		starts.splice(0, starts.length, ...kept);
	}
	return starts.map((item, index) => {
		let end = (starts[index + 1]?.line ?? lines.length + 1) - 1;
		while (end > item.line && !lines[end - 1].trim()) {
			end--;
		}
		return node(item.kind, item.name, item.line, end, lines[item.line - 1].trim().slice(0, 160));
	});
}

function windowNodes(lines: readonly string[], from: number, to: number, size = WINDOW): TreeNode[] {
	const out: TreeNode[] = [];
	for (let start = from; start <= to; start += size) {
		const end = Math.min(to, start + size - 1);
		const first = lines.slice(start - 1, end).find(line => line.trim())?.trim().slice(0, 100) ?? '';
		out.push(node('lines', `L${start}-${end}`, start, end, first));
	}
	return out;
}

function parseImports(lines: readonly string[]): ImportLine[] {
	const out: ImportLine[] = [];
	for (let index = 0; index < Math.min(lines.length, 200); index++) {
		const line = lines[index];
		let text = line;
		if (/^\s*import\s+(?:type\s+)?\{[^}]*$/.test(line)) {
			let end = index;
			while (end < lines.length - 1 && end - index < 30 && !lines[end].includes('}')) {
				end++;
			}
			text = lines.slice(index, end + 1).join(' ');
		}
		const js = /^\s*import\s+(.+?)\s+from\s+['"]([^'"]+)['"]/.exec(text);
		const py = /^\s*from\s+([\w.]+)\s+import\s+(.+)$/.exec(line);
		const pyPlain = /^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(line);
		const req = /(?:const|let|var)\s+(.+?)\s*=\s*require\(['"]([^'"]+)['"]\)/.exec(line);
		const names = (list: string) => list.replace(/[{}()]/g, ' ').split(',').map(part => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).at(-1)!.trim()).filter(name => /^[A-Za-z_$][\w$]*$/.test(name));
		if (js) {
			out.push({ line: index + 1, names: names(js[1]), from: js[2] });
		} else if (req) {
			out.push({ line: index + 1, names: names(req[1]), from: req[2] });
		} else if (py) {
			out.push({ line: index + 1, names: names(py[2]), from: py[1] });
		} else if (pyPlain) {
			out.push({ line: index + 1, names: [pyPlain[2] ?? pyPlain[1].split('.')[0]], from: pyPlain[1] });
		}
	}
	return out;
}

/** Builds the tree of one file: symbols, sections or windows, and the blocks inside long functions. */
export function buildFileTree(file: string, lines: readonly string[], symbols?: readonly ExtractedSymbol[], blocks?: readonly AstBlock[]): FileTree {
	const language = languageOf(file);
	const root = node('file', file, 1, Math.max(1, lines.length));
	const sectional = language === 'markdown' || language === 'yaml' || language === 'sql' || /\.(?:jsonc?|toml|ini|cfg|conf|css|scss|less|mdx|rst)$/i.test(file);
	let nodes = sectional ? sectionNodes(lines, language, file) : [];
	if (nodes.length === 0) {
		const found = symbols && symbols.length > 0 ? symbols : language ? extractSymbols(lines.join('\n'), language) : [];
		nodes = symbolNodes(lines, found);
	}
	const structured = nodes.length > 0;
	if (!structured) {
		nodes = windowNodes(lines, 1, lines.length);
	}
	const stack: TreeNode[] = [root];
	for (const item of nodes) {
		while (stack.length > 1 && item.start > stack.at(-1)!.end) {
			stack.pop();
		}
		const parent = stack.at(-1)!;
		// Locals inside a function are part of that function.
		if (parent !== root && FUNCTION_KINDS.test(parent.kind) && (!FUNCTION_KINDS.test(item.kind) || item.end - item.start < 8)) {
			continue;
		}
		if (item.end > parent.end) {
			item.end = parent.end;
		}
		attach(parent, item);
		stack.push(item);
	}
	if (blocks?.length) {
		addBlocks(root, lines, blocks);
	}
	return { path: file, language, lines, root, imports: parseImports(lines), structured };
}

function addBlocks(root: TreeNode, lines: readonly string[], blocks: readonly AstBlock[]): void {
	for (const block of [...blocks].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)) {
		const host = deepest(root, block.startLine);
		if (host === root || block.endLine > host.end || (block.startLine === host.start && block.endLine === host.end)) {
			continue;
		}
		if (host.children.some(child => child.start <= block.endLine && child.end >= block.startLine)) {
			continue;
		}
		const head = lines[block.startLine - 1]?.trim().slice(0, 120) ?? block.kind;
		attach(host, node('block', head.slice(0, 60), block.startLine, block.endLine, head));
		host.children.sort((a, b) => a.start - b.start);
	}
}

/** The smallest node that holds `line`. */
export function deepest(root: TreeNode, line: number): TreeNode {
	let current = root;
	for (;;) {
		const next = current.children.find(child => child.start <= line && child.end >= line);
		if (!next) {
			return current;
		}
		current = next;
	}
}

/** The smallest named symbol that holds `line`. */
export function symbolAt(tree: FileTree, line: number): TreeNode | undefined {
	let current: TreeNode | undefined = deepest(tree.root, line);
	while (current && current.kind === 'block') {
		current = current.parent;
	}
	return current && current !== tree.root ? current : undefined;
}

export function allSymbols(tree: FileTree): TreeNode[] {
	const out: TreeNode[] = [];
	const walk = (item: TreeNode) => {
		for (const child of item.children) {
			if (child.kind !== 'block') {
				out.push(child);
				walk(child);
			}
		}
	};
	walk(tree.root);
	return out;
}

export function findSymbol(tree: FileTree, name: string): TreeNode | undefined {
	const wanted = name.trim().replace(/\(\)$/, '');
	const parts = wanted.split(/[.:#]+/).filter(Boolean);
	const last = parts.at(-1) ?? wanted;
	const symbols = allSymbols(tree);
	const owner = parts.length > 1 ? parts.at(-2)!.toLowerCase() : undefined;
	const candidates = symbols.filter(item => item.name.toLowerCase() === last.toLowerCase());
	return candidates.find(item => owner && item.parent?.name.toLowerCase() === owner)
		?? candidates.find(item => item.name === last)
		?? candidates[0]
		?? symbols.find(item => item.name.toLowerCase().includes(last.toLowerCase()));
}

export interface Focus {
	terms: readonly string[];
	names: readonly string[];
	/** Lines a search pointed at. */
	anchors?: readonly number[];
}

export function focusOf(text: string, anchors?: readonly number[]): Focus {
	return { terms: queryTerms(text), names: identifiers(text).slice(0, 16), anchors };
}

/** How well each line matches the focus. */
export function lineScores(lines: readonly string[], focus: Focus): Float64Array {
	const scores = new Float64Array(lines.length + 1);
	const terms = new Set(focus.terms);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (!line.trim()) {
			continue;
		}
		let score = 0;
		if (terms.size > 0) {
			const hit = new Set<string>();
			for (const word of splitWords(line.slice(0, 400))) {
				const stemmed = stem(word);
				if (terms.has(stemmed)) {
					hit.add(stemmed);
				}
			}
			score += hit.size;
		}
		for (const name of focus.names) {
			if (line.includes(name)) {
				score += 3;
			}
		}
		scores[index + 1] = score;
	}
	for (const anchor of focus.anchors ?? []) {
		if (anchor >= 1 && anchor <= lines.length) {
			scores[anchor] += 8;
		}
	}
	return scores;
}

function sum(scores: Float64Array, start: number, end: number): number {
	let total = 0;
	for (let line = start; line <= end; line++) {
		total += scores[line] ?? 0;
	}
	return total;
}

function nodeScore(item: TreeNode, scores: Float64Array, focus: Focus): number {
	const body = sum(scores, item.start, item.end);
	let bonus = 0;
	if (focus.names.includes(item.name)) {
		bonus += 12;
	}
	const words = splitWords(item.name).map(stem);
	bonus += words.filter(word => focus.terms.includes(word)).length * 3;
	const length = item.end - item.start + 1;
	return (body + bonus) / Math.sqrt(Math.max(8, length) / 8);
}

/**
 * Goes down from `item` while one child holds most of the matches, and stops where the matches are spread out
 * or the node is small enough.
 */
export function descend(item: TreeNode, scores: Float64Array, maxLines: number): TreeNode {
	let current = item;
	while (current.end - current.start + 1 > maxLines && current.children.length > 0) {
		const total = sum(scores, current.start, current.end);
		if (total <= 0) {
			break;
		}
		let best: TreeNode | undefined;
		let bestScore = 0;
		for (const child of current.children) {
			const score = sum(scores, child.start, child.end);
			if (score > bestScore) {
				best = child;
				bestScore = score;
			}
		}
		if (!best || bestScore < total * 0.6) {
			break;
		}
		current = best;
	}
	return current;
}

/** The lines of `item` around its best match, at most `maxLines` long. */
function windowAround(item: TreeNode, scores: Float64Array, maxLines: number): LineRange {
	let best = item.start;
	for (let line = item.start; line <= item.end; line++) {
		if (scores[line] > scores[best]) {
			best = line;
		}
	}
	const start = Math.max(item.start, Math.min(best - Math.floor(maxLines / 3), item.end - maxLines + 1));
	return [start, Math.min(item.end, start + maxLines - 1)];
}

export interface Selection {
	node: TreeNode;
	range: LineRange;
	/** Headers of the enclosing symbols, so the lines can be understood. */
	context: string[];
}

/** Going up: the signatures of the symbols around a node. */
export function contextAbove(item: TreeNode): string[] {
	const out: string[] = [];
	for (let parent = item.parent; parent && parent.parent; parent = parent.parent) {
		if (parent.kind !== 'block') {
			out.unshift(`L${parent.start} ${parent.signature}`);
		}
	}
	return out;
}

/**
 * The parts of a file that matter for the focus, best first, within `maxLines` lines in total.
 * `skip` holds ranges that were already shown.
 */
export function selectParts(tree: FileTree, focus: Focus, maxLines: number, skip: readonly LineRange[] = []): Selection[] {
	const scores = lineScores(tree.lines, focus);
	const candidates: Array<{ item: TreeNode; score: number }> = [];
	const consider = (item: TreeNode) => {
		const symbols = item.children.filter(child => child.kind !== 'block');
		// A class is read through its members.
		if (symbols.length > 1 && item.end - item.start + 1 > maxLines) {
			symbols.forEach(consider);
			return;
		}
		if (skip.some(([a, b]) => a <= item.start && b >= item.end)) {
			return;
		}
		const length = item.end - item.start + 1;
		// A one-line value says little about what the file does.
		const weight = length <= 2 ? 0.3 : length <= 5 ? 0.6 : 1;
		candidates.push({ item, score: nodeScore(item, scores, focus) * weight });
	};
	tree.root.children.forEach(consider);
	// Code outside every symbol, such as test blocks or route handlers.
	const loose = looseRanges(tree);
	for (const range of loose) {
		if (skip.some(([a, b]) => a <= range.start && b >= range.end)) {
			continue;
		}
		candidates.push({ item: range, score: nodeScore(range, scores, focus) * 0.8 });
	}
	candidates.sort((a, b) => b.score - a.score || a.item.start - b.item.start);
	const picked: Selection[] = [];
	let left = maxLines;
	const top = candidates[0]?.score ?? 0;
	for (const { item, score } of candidates) {
		if (left < 8 || picked.length >= 4) {
			break;
		}
		if (picked.length > 0 && (score <= 0 || score < top * 0.25)) {
			break;
		}
		const room = Math.min(left, Math.max(20, Math.floor(maxLines * 0.75)));
		const inner = descend(item, scores, room);
		const length = inner.end - inner.start + 1;
		const range: LineRange = length <= room ? [inner.start, inner.end] : windowAround(inner, scores, room);
		const context = contextAbove(inner);
		if (range[0] > inner.start && inner.kind !== 'lines') {
			context.push(`L${inner.start} ${inner.signature}`);
		}
		picked.push({ node: inner.kind === 'block' ? symbolAt(tree, inner.start) ?? inner : inner, range, context });
		left -= range[1] - range[0] + 1;
	}
	return picked;
}

/** Windows over the lines of a file that no symbol covers. */
function looseRanges(tree: FileTree): TreeNode[] {
	if (!tree.structured) {
		return [];
	}
	const out: TreeNode[] = [];
	const imports = new Set(tree.imports.map(item => item.line));
	let from = 1;
	const add = (start: number, end: number) => {
		if (end - start + 1 < 12) {
			return;
		}
		const body = tree.lines.slice(start - 1, end).filter((line, index) => line.trim() && !imports.has(start + index) && !/^\s*(?:import|export \*|export \{|from\s)/.test(line));
		if (body.length >= 8) {
			for (const item of windowNodes(tree.lines, start, end)) {
				item.parent = tree.root;
				out.push(item);
			}
		}
	};
	for (const child of tree.root.children) {
		add(from, child.start - 1);
		from = Math.max(from, child.end + 1);
	}
	add(from, tree.lines.length);
	return out;
}

/** The imports that the given lines use, as one short line. */
export function usedImports(tree: FileTree, ranges: readonly LineRange[]): string {
	const text = mergeRanges(ranges).map(([a, b]) => tree.lines.slice(a - 1, b).join('\n')).join('\n');
	const used: string[] = [];
	for (const entry of tree.imports) {
		const names = entry.names.filter(name => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text));
		if (names.length > 0) {
			used.push(`${names.join(', ')} (${entry.from.split('/').at(-1)})`);
		}
	}
	const line = used.join('; ');
	return line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

/** Sideways: the other symbols of the file as one outline line. */
export function outlineOf(tree: FileTree, shown: readonly LineRange[], limit = 24): string {
	const rest = tree.root.children.filter(child => child.kind !== 'lines' && !shown.some(([a, b]) => a <= child.start && b >= child.end));
	const parts = rest.slice(0, limit).map(child => `L${child.start} ${child.name}`);
	if (rest.length > limit) {
		parts.push(`+${rest.length - limit} more`);
	}
	return parts.join(' · ');
}

/** The folder tree of a workspace. */
export interface FolderNode {
	path: string;
	folders: Map<string, FolderNode>;
	files: string[];
}

export function buildFolderTree(paths: Iterable<string>): FolderNode {
	const root: FolderNode = { path: '', folders: new Map(), files: [] };
	for (const file of paths) {
		const parts = file.split('/');
		let current = root;
		for (const part of parts.slice(0, -1)) {
			let next = current.folders.get(part);
			if (!next) {
				next = { path: current.path ? `${current.path}/${part}` : part, folders: new Map(), files: [] };
				current.folders.set(part, next);
			}
			current = next;
		}
		current.files.push(file);
	}
	return root;
}

export function folderAt(root: FolderNode, folder: string): FolderNode | undefined {
	let current: FolderNode | undefined = root;
	for (const part of folder.split('/').filter(Boolean)) {
		current = current?.folders.get(part);
	}
	return current;
}

export function filesUnder(folder: FolderNode, limit = Infinity): string[] {
	const out: string[] = [];
	const queue = [folder];
	while (queue.length > 0 && out.length < limit) {
		const current = queue.shift()!;
		out.push(...current.files.slice(0, limit - out.length));
		queue.push(...current.folders.values());
	}
	return out;
}
