import { createHash } from 'node:crypto';
import { EMBED_DIMS, LOCAL_EMBEDDER, chunkSource, withEmbeddings, type SearchChunk } from '../search-index.ts';
import { extractIntelligence, type ExtractedImport, type ExtractedRef } from './intelligence.ts';
import type { AliasResolver } from './resolve-aliases.ts';
import { extractWithTreeSitter } from './tree-sitter-ast.ts';

export { EMBED_DIMS, LOCAL_EMBEDDER };
export type { ExtractedImport, ExtractedRef };

const SYMBOL_LINE =
	/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:public\s+|private\s+|protected\s+|static\s+)*((?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|def|fn|struct|trait|impl)|pub\s+(?:fn|struct|enum|trait|mod))\s+([A-Za-z_][\w]*)/;

const LANGUAGE_BY_EXT: Record<string, string> = {
	'.ts': 'typescript',
	'.tsx': 'typescript',
	'.js': 'javascript',
	'.jsx': 'javascript',
	'.mjs': 'javascript',
	'.cjs': 'javascript',
	'.py': 'python',
	'.go': 'go',
	'.rs': 'rust',
	'.java': 'java',
	'.kt': 'kotlin',
	'.swift': 'swift',
	'.rb': 'ruby',
	'.php': 'php',
	'.cs': 'csharp',
	'.cpp': 'cpp',
	'.c': 'c',
	'.h': 'c',
	'.md': 'markdown',
	'.sql': 'sql',
	'.prisma': 'prisma',
	'.env': 'env',
	'.yaml': 'yaml',
	'.yml': 'yaml',
	'.svelte': 'svelte',
	'.vue': 'vue',
};

const SVELTE_EXPORT =
	/(?:^|\n)\s*export\s+(?:async\s+)?(?:function\s+|const\s+|let\s+|class\s+)([A-Za-z_][\w]*)/g;
const SVELTE_PROP = /(?:^|\n)\s*export\s+let\s+([A-Za-z_][\w]*)/g;
const VUE_OPTIONS_NAME = /(?:^|\n)\s*name\s*:\s*['"`]([^'"`]+)['"`]/g;
const VUE_METHODS = /(?:^|\n)\s*(?:async\s+)?([A-Za-z_][\w]*)\s*\([^)]*\)\s*\{/g;
const VUE_DEFINE = /define(?:Props|Emits|Model|Expose|Options)\s*(?:<[^>]*>)?\s*\(/g;
const COMPONENT_TAG = /<\/?([A-Z][A-Za-z0-9_]*)\b/g;
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;

const KOTLIN_DECL =
	/(?:^|\n)\s*(?:(?:public|private|protected|internal|open|abstract|override|suspend|inline|crossinline|noinline|actual|expect|companion)\s+)*(fun|class|interface|object|typealias|enum\s+class|data\s+class|sealed\s+class|sealed\s+interface)\s+([A-Za-z_][\w]*)/g;
const SWIFT_DECL =
	/(?:^|\n)\s*(?:(?:public|private|fileprivate|internal|open|final|static|override|mutating|nonmutating|async|throws|rethrows|nonisolated)\s+)*(func|class|struct|enum|protocol|actor|extension|typealias)\s+([A-Za-z_][\w]*)/g;

export interface ExtractedSymbol {
	name: string;
	kind: string;
	startLine: number;
	endLine: number;
}

export interface ExtractedChunk {
	symbol: string;
	startLine: number;
	text: string;
	vector: number[];
}

export type ExtractParser = 'tree-sitter' | 'regex';

export interface ExtractedFile {
	path: string;
	contentHash: string;
	language: string;
	size: number;
	symbols: ExtractedSymbol[];
	chunks: ExtractedChunk[];
	imports: ExtractedImport[];
	refs: ExtractedRef[];
	parser: ExtractParser;
}

export function contentHash(content: string): string {
	return createHash('sha256').update(content).digest('hex').slice(0, 32);
}

export function languageOf(filePath: string): string {
	const base = filePath.replace(/\\/g, '/').split('/').pop() ?? '';
	const lower = base.toLowerCase();
	if (lower.startsWith('.env') || lower.endsWith('.env') || lower === 'env.example') {
		return 'env';
	}
	if (lower.endsWith('.prisma')) {
		return 'prisma';
	}
	const dot = base.lastIndexOf('.');
	if (dot <= 0) {
		return '';
	}
	return LANGUAGE_BY_EXT[base.slice(dot).toLowerCase()] ?? '';
}

export function extractSymbols(content: string, language = ''): ExtractedSymbol[] {
	if (language === 'svelte' || language === 'vue') {
		return extractFrontendSymbols(content, language);
	}
	if (language === 'kotlin' || language === 'swift') {
		return extractJvmMobileSymbols(content, language);
	}
	const lines = content.split('\n');
	const symbols: ExtractedSymbol[] = [];
	for (let index = 0; index < lines.length; index++) {
		const trimmed = lines[index].trim();
		const match = SYMBOL_LINE.exec(trimmed);
		if (!match) {
			continue;
		}
		const kind = (match[1] || 'symbol').replace(/\s+/g, ' ').trim();
		const name = match[2];
		if (!name) {
			continue;
		}
		symbols.push({ name, kind, startLine: index + 1, endLine: index + 1 });
	}
	return symbols.slice(0, 500);
}

/** Regex extractors for Kotlin/Swift until Tree-sitter WASM grammars ship. */
function extractJvmMobileSymbols(content: string, language: 'kotlin' | 'swift'): ExtractedSymbol[] {
	const symbols: ExtractedSymbol[] = [];
	const seen = new Set<string>();
	const push = (name: string, kind: string, startLine: number) => {
		const key = `${name}:${kind}:${startLine}`;
		if (!name || seen.has(key)) {
			return;
		}
		seen.add(key);
		symbols.push({ name, kind, startLine, endLine: startLine });
	};
	const pattern = language === 'kotlin' ? KOTLIN_DECL : SWIFT_DECL;
	for (const match of content.matchAll(pattern)) {
		const kind = (match[1] || 'symbol').replace(/\s+/g, ' ').trim();
		push(match[2], kind, lineOffset(content, match.index ?? 0));
	}
	return symbols.slice(0, 500);
}

/** Regex extractors for Svelte/Vue until Tree-sitter WASM grammars ship. */
function extractFrontendSymbols(content: string, language: 'svelte' | 'vue'): ExtractedSymbol[] {
	const symbols: ExtractedSymbol[] = [];
	const seen = new Set<string>();
	const push = (name: string, kind: string, startLine: number) => {
		const key = `${name}:${kind}:${startLine}`;
		if (!name || seen.has(key)) {
			return;
		}
		seen.add(key);
		symbols.push({ name, kind, startLine, endLine: startLine });
	};

	for (const block of scriptBlocks(content)) {
		const blockSymbols = extractSymbols(block.text);
		for (const symbol of blockSymbols) {
			push(symbol.name, symbol.kind, block.startLine + symbol.startLine - 1);
		}
		if (language === 'svelte') {
			for (const match of block.text.matchAll(SVELTE_EXPORT)) {
				push(match[1], 'export', block.startLine + lineOffset(block.text, match.index ?? 0) - 1);
			}
			for (const match of block.text.matchAll(SVELTE_PROP)) {
				push(match[1], 'prop', block.startLine + lineOffset(block.text, match.index ?? 0) - 1);
			}
		}
		if (language === 'vue') {
			for (const match of block.text.matchAll(VUE_OPTIONS_NAME)) {
				push(match[1], 'component', block.startLine + lineOffset(block.text, match.index ?? 0) - 1);
			}
			if (/\bmethods\s*:/.test(block.text) || /\bsetup\s*\(/.test(block.text) || /<script\b[^>]*\bsetup\b/i.test(content)) {
				for (const match of block.text.matchAll(VUE_METHODS)) {
					const name = match[1];
					if (!name || name === 'if' || name === 'for' || name === 'while' || name === 'switch') {
						continue;
					}
					push(name, 'method', block.startLine + lineOffset(block.text, match.index ?? 0) - 1);
				}
			}
			for (const match of block.text.matchAll(VUE_DEFINE)) {
				push(match[0].replace(/\s*\($/, ''), 'macro', block.startLine + lineOffset(block.text, match.index ?? 0) - 1);
			}
		}
	}

	for (const match of content.matchAll(COMPONENT_TAG)) {
		push(match[1], 'component-ref', lineOffset(content, match.index ?? 0));
	}
	return symbols.slice(0, 500);
}

function scriptBlocks(content: string): Array<{ text: string; startLine: number }> {
	const blocks: Array<{ text: string; startLine: number }> = [];
	for (const match of content.matchAll(SCRIPT_BLOCK)) {
		const text = match[1] ?? '';
		const startLine = lineOffset(content, (match.index ?? 0) + match[0].indexOf(text));
		blocks.push({ text, startLine });
	}
	return blocks;
}

function lineOffset(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < content.length; i++) {
		if (content[i] === '\n') {
			line++;
		}
	}
	return line;
}

/** Sync regex extraction. Prefer `extractFileAsync` when Tree-sitter is available. */
export function extractFile(
	filePath: string,
	content: string,
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
): ExtractedFile {
	const normalized = filePath.replace(/\\/g, '/');
	const language = languageOf(filePath);
	const symbols = extractSymbols(content, language);
	const chunks = withEmbeddings(chunkSource(normalized, content)).map((chunk: SearchChunk) => ({
		symbol: chunk.symbol,
		startLine: chunk.startLine,
		text: chunk.text,
		vector: chunk.vector ?? [],
	}));
	return finalizeExtraction({
		path: normalized,
		contentHash: contentHash(content),
		language,
		size: content.length,
		symbols,
		chunks,
		parser: 'regex',
	}, content, knownPaths, aliases);
}

/** Prefer Tree-sitter AST symbols/chunks; fall back to regex extraction. */
export async function extractFileAsync(
	filePath: string,
	content: string,
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
): Promise<ExtractedFile> {
	const language = languageOf(filePath);
	const normalized = filePath.replace(/\\/g, '/');
	const hash = contentHash(content);
	try {
		const ast = await extractWithTreeSitter(normalized, content, language);
		if (ast && ast.symbols.length > 0) {
			return finalizeExtraction({
				path: normalized,
				contentHash: hash,
				language,
				size: content.length,
				symbols: ast.symbols,
				chunks: ast.chunks,
				parser: 'tree-sitter',
			}, content, knownPaths, aliases, ast.refs);
		}
	} catch {
		// fall through to regex
	}
	const fallback = extractFile(normalized, content, knownPaths, aliases);
	return { ...fallback, contentHash: hash, language, size: content.length };
}

function finalizeExtraction(
	base: Omit<ExtractedFile, 'imports' | 'refs'> & { imports?: ExtractedImport[]; refs?: ExtractedRef[] },
	content: string,
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
	astRefs?: readonly ExtractedRef[],
): ExtractedFile {
	const intel = extractIntelligence(base.path, content, base.language, base.symbols, knownPaths, aliases, astRefs);
	const symbols = mergeSymbols(base.symbols, intel.extraSymbols);
	const chunks = [...base.chunks, ...intel.extraChunks].slice(0, 120);
	return {
		...base,
		symbols,
		chunks,
		imports: intel.imports,
		refs: intel.refs,
	};
}

function mergeSymbols(primary: ExtractedSymbol[], extra: ExtractedSymbol[]): ExtractedSymbol[] {
	const seen = new Set(primary.map(symbol => `${symbol.name}:${symbol.kind}:${symbol.startLine}`));
	const merged = [...primary];
	for (const symbol of extra) {
		const key = `${symbol.name}:${symbol.kind}:${symbol.startLine}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		merged.push(symbol);
	}
	return merged.slice(0, 700);
}

export function encodeVector(vector: number[]): string {
	return JSON.stringify(vector);
}

export function decodeVector(raw: string | null | undefined): number[] | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value = JSON.parse(raw);
		if (!Array.isArray(value) || value.length !== EMBED_DIMS) {
			return undefined;
		}
		return value.every((item: unknown) => typeof item === 'number') ? value as number[] : undefined;
	} catch {
		return undefined;
	}
}
