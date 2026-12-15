/**
 * Tree-sitter AST symbol/chunk extraction for the code index.
 * Uses @vscode/tree-sitter-wasm grammars when present; callers fall back to regex.
 */

import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
	let tree;
	try {
		tree = parser.parse(content);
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
		tree.delete();
		parser.delete?.();
		return undefined;
	}

	const symbols: ExtractedSymbol[] = [];
	const rawChunks: Array<{ symbol: string; startLine: number; text: string }> = [];
	const seen = new Set<string>();
	const definedNames = new Set<string>();
	const refs: ExtractedRef[] = [];
	const refSeen = new Set<string>();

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
			symbols.push({ name, kind, startLine, endLine });
			const text = content.slice(node.startIndex, node.endIndex).slice(0, 2_000);
			if (text.trim()) {
				rawChunks.push({ symbol: name, startLine, text });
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
		tree.delete();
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
	const here = path.dirname(fileURLToPath(import.meta.url));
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
