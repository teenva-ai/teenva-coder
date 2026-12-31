/**
 * Tree-sitter AST symbol/chunk extraction for the code index.
 * Uses @vscode/tree-sitter-wasm grammars when present; callers fall back to regex.
 */

import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ExtractedChunk, ExtractedRef, ExtractedSymbol } from './extract.ts';
import { withEmbeddings } from '../search-index.ts';

type TreeSitterModule = typeof import('@vscode/tree-sitter-wasm');
type Parser = InstanceType<TreeSitterModule['Parser']>;
type Language = Awaited<ReturnType<TreeSitterModule['Language']['load']>>;

const WASM_BY_LANGUAGE: Record<string, string> = {
	typescript: 'tree-sitter-typescript.wasm',
	tsx: 'tree-sitter-tsx.wasm',
	javascript: 'tree-sitter-javascript.wasm',
	python: 'tree-sitter-python.wasm',
	go: 'tree-sitter-go.wasm',
	rust: 'tree-sitter-rust.wasm',
	java: 'tree-sitter-java.wasm',
	ruby: 'tree-sitter-ruby.wasm',
	php: 'tree-sitter-php.wasm',
	csharp: 'tree-sitter-c-sharp.wasm',
	cpp: 'tree-sitter-cpp.wasm',
	bash: 'tree-sitter-bash.wasm',
};

/** Map extract language / extension family → grammar id. */
const GRAMMAR_FOR_LANGUAGE: Record<string, string> = {
	typescript: 'typescript',
	javascript: 'javascript',
	python: 'python',
	go: 'go',
	rust: 'rust',
	java: 'java',
	ruby: 'ruby',
	php: 'php',
	csharp: 'csharp',
	cpp: 'cpp',
	c: 'cpp',
	shell: 'bash',
};

const EXT_TO_GRAMMAR: Record<string, string> = {
	'.ts': 'typescript',
	'.mts': 'typescript',
	'.cts': 'typescript',
	'.tsx': 'tsx',
	'.js': 'javascript',
	'.jsx': 'javascript',
	'.mjs': 'javascript',
	'.cjs': 'javascript',
	'.py': 'python',
	'.go': 'go',
	'.rs': 'rust',
	'.java': 'java',
	'.rb': 'ruby',
	'.php': 'php',
	'.cs': 'csharp',
	'.cpp': 'cpp',
	'.cc': 'cpp',
	'.cxx': 'cpp',
	'.h': 'cpp',
	'.hpp': 'cpp',
	'.sh': 'bash',
	'.bash': 'bash',
};

const DEFINITION_QUERIES: Record<string, string> = {
	typescript: `
		(function_declaration name: (identifier) @name) @def
		(generator_function_declaration name: (identifier) @name) @def
		(class_declaration name: (type_identifier) @name) @def
		(method_definition name: (property_identifier) @name) @def
		(interface_declaration name: (type_identifier) @name) @def
		(type_alias_declaration name: (type_identifier) @name) @def
		(enum_declaration name: (identifier) @name) @def
		(internal_module name: (identifier) @name) @def
		(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression) (generator_function)])) @def
		(export_statement declaration: (function_declaration name: (identifier) @name) @def)
		(export_statement declaration: (class_declaration name: (type_identifier) @name) @def)
	`,
	tsx: `
		(function_declaration name: (identifier) @name) @def
		(class_declaration name: (type_identifier) @name) @def
		(method_definition name: (property_identifier) @name) @def
		(interface_declaration name: (type_identifier) @name) @def
		(type_alias_declaration name: (type_identifier) @name) @def
		(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @def
	`,
	javascript: `
		(function_declaration name: (identifier) @name) @def
		(generator_function_declaration name: (identifier) @name) @def
		(class_declaration name: (identifier) @name) @def
		(method_definition name: (property_identifier) @name) @def
		(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression) (generator_function)])) @def
		(export_statement declaration: (function_declaration name: (identifier) @name) @def)
		(export_statement declaration: (class_declaration name: (identifier) @name) @def)
	`,
	python: `
		(function_definition name: (identifier) @name) @def
		(class_definition name: (identifier) @name) @def
	`,
	go: `
		(function_declaration name: (identifier) @name) @def
		(method_declaration name: (field_identifier) @name) @def
		(type_declaration (type_spec name: (type_identifier) @name) @def)
	`,
	rust: `
		(function_item name: (identifier) @name) @def
		(struct_item name: (type_identifier) @name) @def
		(enum_item name: (type_identifier) @name) @def
		(impl_item type: (type_identifier) @name) @def
		(trait_item name: (type_identifier) @name) @def
		(mod_item name: (identifier) @name) @def
	`,
	java: `
		(method_declaration name: (identifier) @name) @def
		(class_declaration name: (identifier) @name) @def
		(interface_declaration name: (identifier) @name) @def
		(enum_declaration name: (identifier) @name) @def
		(constructor_declaration name: (identifier) @name) @def
	`,
	ruby: `
		(method name: (identifier) @name) @def
		(class name: (constant) @name) @def
		(module name: (constant) @name) @def
	`,
	php: `
		(function_definition name: (name) @name) @def
		(class_declaration name: (name) @name) @def
		(method_declaration name: (name) @name) @def
	`,
	csharp: `
		(method_declaration name: (identifier) @name) @def
		(class_declaration name: (identifier) @name) @def
		(interface_declaration name: (identifier) @name) @def
		(struct_declaration name: (identifier) @name) @def
		(enum_declaration name: (identifier) @name) @def
		(constructor_declaration name: (identifier) @name) @def
	`,
	cpp: `
		(function_definition declarator: (function_declarator declarator: (identifier) @name)) @def
		(class_specifier name: (type_identifier) @name) @def
		(struct_specifier name: (type_identifier) @name) @def
	`,
	bash: `
		(function_definition name: (word) @name) @def
	`,
};

const REF_QUERIES: Record<string, string> = {
	typescript: `
		(call_expression function: (identifier) @name) @ref
		(call_expression function: (member_expression property: (property_identifier) @name)) @ref
		(new_expression constructor: (identifier) @name) @ref
		(type_annotation (type_identifier) @name) @ref
		(type_identifier) @name
	`,
	tsx: `
		(call_expression function: (identifier) @name) @ref
		(call_expression function: (member_expression property: (property_identifier) @name)) @ref
		(new_expression constructor: (identifier) @name) @ref
		(type_identifier) @name
	`,
	javascript: `
		(call_expression function: (identifier) @name) @ref
		(call_expression function: (member_expression property: (property_identifier) @name)) @ref
		(new_expression constructor: (identifier) @name) @ref
	`,
	python: `
		(call function: (identifier) @name) @ref
		(call function: (attribute attribute: (identifier) @name)) @ref
	`,
	go: `
		(call_expression function: (identifier) @name) @ref
		(call_expression function: (selector_expression field: (field_identifier) @name)) @ref
	`,
	rust: `
		(call_expression function: (identifier) @name) @ref
		(call_expression function: (field_expression field: (field_identifier) @name)) @ref
	`,
	java: `
		(method_invocation name: (identifier) @name) @ref
		(object_creation_expression type: (type_identifier) @name) @ref
	`,
};

export interface AstExtraction {
	symbols: ExtractedSymbol[];
	chunks: ExtractedChunk[];
	refs: ExtractedRef[];
	parser: 'tree-sitter';
	grammar: string;
	/** True when the tree was updated from the previous parse of the same file instead of built from scratch. */
	incremental: boolean;
	/** Symbols whose text was left out of the chunks because it holds a syntax error. */
	errorChunksSkipped: number;
}

let initPromise: Promise<boolean> | undefined;
let ParserClass: TreeSitterModule['Parser'] | undefined;
let QueryClass: TreeSitterModule['Query'] | undefined;
let wasmDir: string | undefined;
const languages = new Map<string, Language>();

export function grammarForFile(filePath: string, languageHint = ''): string | undefined {
	const base = filePath.replace(/\\/g, '/').split('/').pop() ?? '';
	const dot = base.lastIndexOf('.');
	const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
	if (EXT_TO_GRAMMAR[ext]) {
		return EXT_TO_GRAMMAR[ext];
	}
	const mapped = GRAMMAR_FOR_LANGUAGE[languageHint];
	return mapped && WASM_BY_LANGUAGE[mapped] ? mapped : undefined;
}

export async function ensureTreeSitter(): Promise<boolean> {
	if (!initPromise) {
		initPromise = loadTreeSitter();
	}
	return initPromise;
}

export function treeSitterReady(): boolean {
	return ParserClass !== undefined && wasmDir !== undefined;
}

type SyntaxNode = NonNullable<ReturnType<Parser['parse']>>['rootNode'];
type TreeSitterTree = NonNullable<ReturnType<Parser['parse']>>;

const CONTAINER_TYPES = new Set([
	'class_declaration', 'abstract_class_declaration', 'class_definition', 'class_specifier', 'struct_specifier', 'struct_item',
	'impl_item', 'trait_item', 'interface_declaration', 'enum_declaration', 'enum_item', 'struct_declaration', 'class', 'module',
	'mod_item', 'internal_module', 'type_spec',
]);

/** Symbols for which a parent makes sense: members of a class, impl, interface or module. */
function parentOf(node: SyntaxNode): string {
	let current = node.parent;
	for (let depth = 0; current && depth < 8; depth++, current = current.parent) {
		if (!CONTAINER_TYPES.has(current.type)) {
			continue;
		}
		const named = current.childForFieldName('name') ?? current.childForFieldName('type');
		const text = named?.text?.trim();
		if (text) {
			return text.slice(0, 120);
		}
	}
	return '';
}

/** The declaration up to its body, on one line, so parameters and return type are visible without opening the file. */
export function signatureOf(node: SyntaxNode, content: string): string {
	const body = node.childForFieldName('body');
	const raw = body && body.startIndex > node.startIndex
		? content.slice(node.startIndex, body.startIndex)
		: (content.slice(node.startIndex, Math.min(node.endIndex, node.startIndex + 400)).split('\n')[0] ?? '');
	return raw.replace(/\s+/g, ' ').trim().replace(/[{:]\s*$/, '').trim().slice(0, 300);
}

function stripCommentMarkers(text: string): string {
	return text
		.replace(/^\s*\/\*+|\*+\/\s*$/g, '')
		.split('\n')
		.map(line => line.replace(/^\s*(?:\/\/\/?|#+|\*+|--)\s?/, '').trimEnd())
		.join('\n')
		.trim();
}

/** The doc comment above a symbol, or a Python docstring at the top of its body. */
export function docOf(node: SyntaxNode, grammar: string): string {
	if (grammar === 'python') {
		const first = node.childForFieldName('body')?.namedChild(0);
		const literal = first?.type === 'expression_statement' ? first.namedChild(0) : undefined;
		if (literal?.type === 'string') {
			return (literal.text ?? '').replace(/^[rRuUbBfF]*("""|\'\'\'|"|\')|("""|\'\'\'|"|\')$/g, '').trim().slice(0, 400);
		}
		return '';
	}
	let anchor: SyntaxNode = node;
	if (node.parent?.type === 'export_statement') {
		anchor = node.parent;
	}
	const lines: string[] = [];
	let previous = anchor.previousNamedSibling;
	let expectedRow = anchor.startPosition.row;
	while (previous && (previous.type === 'comment' || previous.type === 'line_comment' || previous.type === 'block_comment') && previous.endPosition.row >= expectedRow - 1) {
		lines.unshift(stripCommentMarkers(previous.text ?? ''));
		expectedRow = previous.startPosition.row;
		previous = previous.previousNamedSibling;
	}
	return lines.join('\n').trim().slice(0, 400);
}

export function isExported(node: SyntaxNode, grammar: string, name: string): boolean {
	switch (grammar) {
		case 'typescript':
		case 'tsx':
		case 'javascript': {
			let current: SyntaxNode | null = node;
			for (let depth = 0; current && depth < 5; depth++, current = current.parent) {
				if (current.type === 'export_statement') {
					return true;
				}
			}
			return false;
		}
		case 'python':
			return !name.startsWith('_');
		case 'go':
			return /^[A-Z]/.test(name);
		case 'rust':
			return (node.text ?? '').startsWith('pub');
		case 'java':
		case 'csharp':
		case 'php':
			return /^(?:@\w+\s+)*(?:[\w]+\s+)*public\b/.test((node.text ?? '').slice(0, 160));
		default:
			return true;
	}
}

interface CachedTree {
	content: string;
	grammar: string;
	tree: TreeSitterTree;
}

const TREE_CACHE_LIMIT = 24;
const treeCache = new Map<string, CachedTree>();

export function treeCacheSize(): number {
	return treeCache.size;
}

export function clearTreeCache(): void {
	for (const entry of treeCache.values()) {
		entry.tree.delete();
	}
	treeCache.clear();
}

function pointAt(text: string, index: number): { row: number; column: number } {
	let row = 0;
	let last = -1;
	for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) {
		row++;
		last = i;
	}
	return { row, column: index - last - 1 };
}

/** The single edit that turns `before` into `after`: the differing middle between their common head and tail. */
export function singleEdit(before: string, after: string): { startIndex: number; oldEndIndex: number; newEndIndex: number } {
	const max = Math.min(before.length, after.length);
	let head = 0;
	while (head < max && before.charCodeAt(head) === after.charCodeAt(head)) {
		head++;
	}
	let tail = 0;
	while (tail < max - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) {
		tail++;
	}
	return { startIndex: head, oldEndIndex: before.length - tail, newEndIndex: after.length - tail };
}

function parseWithCache(parser: Parser, key: string, grammar: string, content: string): { tree: TreeSitterTree | null; incremental: boolean } {
	const cached = treeCache.get(key);
	if (cached && cached.grammar === grammar) {
		if (cached.content === content) {
			treeCache.delete(key);
			treeCache.set(key, cached);
			return { tree: cached.tree, incremental: true };
		}
		const edit = singleEdit(cached.content, content);
		try {
			cached.tree.edit({
				startIndex: edit.startIndex,
				oldEndIndex: edit.oldEndIndex,
				newEndIndex: edit.newEndIndex,
				startPosition: pointAt(cached.content, edit.startIndex),
				oldEndPosition: pointAt(cached.content, edit.oldEndIndex),
				newEndPosition: pointAt(content, edit.newEndIndex),
			});
			const tree = parser.parse(content, cached.tree);
			if (tree) {
				cached.tree.delete();
				treeCache.set(key, { content, grammar, tree });
				return { tree, incremental: true };
			}
		} catch {
			// fall back to a full parse below
		}
		cached.tree.delete();
		treeCache.delete(key);
	}
	const tree = parser.parse(content);
	if (tree) {
		treeCache.delete(key);
		treeCache.set(key, { content, grammar, tree });
		while (treeCache.size > TREE_CACHE_LIMIT) {
			const oldest = treeCache.keys().next().value as string;
			treeCache.get(oldest)?.tree.delete();
			treeCache.delete(oldest);
		}
	}
	return { tree, incremental: false };
}

const BLOCK_TYPES = new Set([
	'if_statement', 'for_statement', 'for_in_statement', 'for_of_statement', 'while_statement', 'do_statement', 'try_statement',
	'switch_statement', 'switch_case', 'switch_default', 'case_statement', 'match_statement', 'match_expression', 'match_arm',
	'if_expression', 'for_expression', 'while_expression', 'loop_expression', 'with_statement', 'enhanced_for_statement',
	'foreach_statement', 'for_range_loop', 'switch_block_statement_group', 'case_clause', 'expression_case', 'type_case',
	'communication_case', 'default_case', 'when', 'if', 'unless', 'while', 'for', 'case', 'begin', 'do_block',
]);

export interface AstBlock {
	kind: string;
	startLine: number;
	endLine: number;
}

/** Control-flow blocks of a file, for choosing lines inside a long function. Empty without a grammar. */
export async function extractBlocks(filePath: string, content: string, languageHint = ''): Promise<AstBlock[]> {
	const grammar = grammarForFile(filePath, languageHint);
	if (!grammar || !(await ensureTreeSitter()) || !ParserClass) {
		return [];
	}
	const language = await loadLanguage(grammar);
	if (!language) {
		return [];
	}
	const parser = new ParserClass();
	try {
		parser.setLanguage(language);
		const { tree } = parseWithCache(parser, `${grammar}:${filePath}`, grammar, content);
		if (!tree) {
			return [];
		}
		const blocks: AstBlock[] = [];
		const cursor = tree.walk();
		try {
			let depth = 0;
			while (blocks.length < 2000) {
				const node = cursor.currentNode;
				if (BLOCK_TYPES.has(node.type)) {
					const startLine = node.startPosition.row + 1;
					const endLine = node.endPosition.row + 1;
					if (endLine - startLine >= 2) {
						blocks.push({ kind: node.type.replace(/_(?:statement|expression)$/, ''), startLine, endLine });
					}
				}
				if (cursor.gotoFirstChild()) {
					depth++;
					continue;
				}
				while (!cursor.gotoNextSibling()) {
					if (depth === 0 || !cursor.gotoParent()) {
						return blocks;
					}
					depth--;
				}
			}
		} finally {
			cursor.delete();
		}
		return blocks;
	} catch {
		return [];
	} finally {
		parser.delete?.();
	}
}

export async function extractWithTreeSitter(
	filePath: string,
	content: string,
	languageHint = '',
): Promise<AstExtraction | undefined> {
	const grammar = grammarForFile(filePath, languageHint);
	if (!grammar) {
		return undefined;
	}
	const ready = await ensureTreeSitter();
	if (!ready || !ParserClass || !QueryClass) {
		return undefined;
	}
	const language = await loadLanguage(grammar);
	if (!language) {
		return undefined;
	}
	const querySource = DEFINITION_QUERIES[grammar];
	if (!querySource) {
		return undefined;
	}

	const parser = new ParserClass();
	parser.setLanguage(language);
	let tree: TreeSitterTree | null;
	let incremental = false;
	try {
		const parsed = parseWithCache(parser, `${grammar}:${filePath}`, grammar, content);
		tree = parsed.tree;
		incremental = parsed.incremental;
	} catch {
		parser.delete?.();
		return undefined;
	}
	if (!tree) {
		parser.delete?.();
		return undefined;
	}

	let query;
	try {
		query = new QueryClass(language, querySource);
	} catch {
		parser.delete?.();
		return undefined;
	}

	const symbols: ExtractedSymbol[] = [];
	const rawChunks: Array<{ symbol: string; startLine: number; text: string }> = [];
	const seen = new Set<string>();
	const definedNames = new Set<string>();
	const refs: ExtractedRef[] = [];
	const refSeen = new Set<string>();
	let errorChunksSkipped = 0;

	try {
		const matches = query.matches(tree.rootNode);
		for (const match of matches) {
			const def = match.captures.find(capture => capture.name === 'def' || capture.name.endsWith('.def'));
			const nameCap = match.captures.find(capture => capture.name === 'name' || capture.name.endsWith('.name'));
			const node = def?.node ?? nameCap?.node;
			const nameNode = nameCap?.node;
			if (!node || !nameNode) {
				continue;
			}
			const name = nameNode.text?.trim();
			if (!name || name.length > 120) {
				continue;
			}
			const kind = node.type || 'symbol';
			const startLine = node.startPosition.row + 1;
			const endLine = node.endPosition.row + 1;
			const key = `${name}:${kind}:${startLine}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			definedNames.add(name);
			const parent = parentOf(node);
			symbols.push({
				name,
				kind,
				startLine,
				endLine,
				...(parent ? { parent } : {}),
				signature: signatureOf(node, content),
				doc: docOf(node, grammar),
				exported: isExported(node, grammar, name),
			});
			if (node.hasError) {
				// A symbol with a syntax error still gets a symbol row, but its broken text is not worth searching.
				errorChunksSkipped++;
			} else {
				const text = content.slice(node.startIndex, node.endIndex).slice(0, 2_000);
				if (text.trim()) {
					rawChunks.push({ symbol: name, startLine, text });
				}
			}
		}

		const refSource = REF_QUERIES[grammar];
		if (refSource && QueryClass) {
			let refQuery;
			try {
				refQuery = new QueryClass(language, refSource);
				for (const match of refQuery.matches(tree.rootNode)) {
					const nameCap = match.captures.find(capture => capture.name === 'name' || capture.name.endsWith('.name'));
					const name = nameCap?.node?.text?.trim();
					if (!name || name.length < 2 || name.length > 120 || definedNames.has(name)) {
						continue;
					}
					const startLine = (nameCap?.node?.startPosition.row ?? 0) + 1;
					const key = `${name}:${startLine}`;
					if (refSeen.has(key)) {
						continue;
					}
					refSeen.add(key);
					const kind = match.captures.some(capture => capture.name === 'ref' || capture.name.endsWith('.ref'))
						? 'call'
						: 'type';
					refs.push({ name, kind, startLine });
				}
			} catch {
				// grammar query mismatch — keep defs only
			} finally {
				refQuery?.delete?.();
			}
		}
	} finally {
		query.delete?.();
		parser.delete?.();
	}

	if (symbols.length === 0) {
		return undefined;
	}

	const chunks = withEmbeddings(
		rawChunks.slice(0, 80).map(chunk => ({
			path: filePath.replace(/\\/g, '/'),
			symbol: chunk.symbol,
			startLine: chunk.startLine,
			text: chunk.text,
		})),
	).map(chunk => ({
		symbol: chunk.symbol,
		startLine: chunk.startLine,
		text: chunk.text,
		vector: chunk.vector ?? [],
	}));

	return {
		symbols: symbols.slice(0, 500),
		chunks,
		refs: refs.slice(0, 400),
		parser: 'tree-sitter',
		grammar,
		incremental,
		errorChunksSkipped,
	};
}

async function loadTreeSitter(): Promise<boolean> {
	try {
		const dir = await resolveWasmDir();
		if (!dir) {
			return false;
		}
		wasmDir = dir;
		const mod = await import('@vscode/tree-sitter-wasm');
		const TreeSitter = (mod as { default?: TreeSitterModule }).default ?? (mod as TreeSitterModule);
		ParserClass = TreeSitter.Parser;
		QueryClass = TreeSitter.Query;
		const runtimeWasm = path.join(dir, 'tree-sitter.wasm');
		await ParserClass.init({
			locateFile: () => runtimeWasm,
		});
		return true;
	} catch {
		ParserClass = undefined;
		QueryClass = undefined;
		wasmDir = undefined;
		return false;
	}
}

async function loadLanguage(grammar: string): Promise<Language | undefined> {
	const existing = languages.get(grammar);
	if (existing) {
		return existing;
	}
	if (!wasmDir) {
		return undefined;
	}
	const fileName = WASM_BY_LANGUAGE[grammar];
	if (!fileName) {
		return undefined;
	}
	try {
		const bytes = await readFile(path.join(wasmDir, fileName));
		const mod = await import('@vscode/tree-sitter-wasm');
		const TreeSitter = (mod as { default?: TreeSitterModule }).default ?? (mod as TreeSitterModule);
		const language = await TreeSitter.Language.load(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
		languages.set(grammar, language);
		return language;
	} catch {
		return undefined;
	}
}

async function resolveWasmDir(): Promise<string | undefined> {
	// The editor bundle is CommonJS, so this cannot use import.meta.url.
	const here = typeof __dirname === 'string' ? __dirname : process.cwd();
	const candidates = [
		path.resolve(process.cwd(), 'node_modules/@vscode/tree-sitter-wasm/wasm'),
		path.resolve(process.cwd(), '../node_modules/@vscode/tree-sitter-wasm/wasm'),
		path.resolve(here, '../../../node_modules/@vscode/tree-sitter-wasm/wasm'),
		path.resolve(here, '../../../../node_modules/@vscode/tree-sitter-wasm/wasm'),
		path.resolve(here, '../../../../../node_modules/@vscode/tree-sitter-wasm/wasm'),
		path.resolve(here, '../../../../../../node_modules/@vscode/tree-sitter-wasm/wasm'),
	];
	for (const candidate of candidates) {
		try {
			await access(path.join(candidate, 'tree-sitter.wasm'));
			await access(path.join(candidate, 'tree-sitter-typescript.wasm'));
			return candidate;
		} catch {
			continue;
		}
	}
	return undefined;
}
