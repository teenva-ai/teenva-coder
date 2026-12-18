/**
 * Repo intelligence extractors: imports, refs, DB schema, API endpoints, env/config keys.
 */

import { withEmbeddings } from '../search-index.ts';
import type { ExtractedChunk, ExtractedSymbol } from './extract.ts';
import { resolveWithAliases, type AliasResolver } from './resolve-aliases.ts';
import { extractConfig, extractEnvUsage } from './config-extract.ts';
import { extractApiCalls, extractEndpoints } from './endpoints.ts';
import { extractPackages, isManifestPath } from './manifests.ts';
import { extractColumns } from './schema-extract.ts';
import { componentSymbols } from '../components.ts';
import { tokenSymbols } from '../design-tokens.ts';
import type { ExtractedColumn, ExtractedEndpoint, ExtractedPackage } from './types.ts';

export interface ExtractedImport {
	imported: string;
	resolved: string;
	kind: string;
	startLine: number;
}

export interface ExtractedRef {
	name: string;
	kind: string;
	startLine: number;
}

export interface IntelligenceExtras {
	imports: ExtractedImport[];
	refs: ExtractedRef[];
	extraSymbols: ExtractedSymbol[];
	extraChunks: ExtractedChunk[];
	packages: ExtractedPackage[];
	endpoints: ExtractedEndpoint[];
	dbColumns: ExtractedColumn[];
}

const IMPORT_JS =
	/(?:^|\n)\s*(?:import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|export\s+(?:type\s+)?[\s\S]*?\s+from\s+|.*?require\s*\(|.*?import\s*\()\s*['"]([^'"]+)['"]/g;
const IMPORT_PY = /(?:^|\n)\s*(?:from\s+([.\w]+)\s+import\s+|import\s+([.\w]+))/g;
const IMPORT_GO = /(?:^|\n)\s*(?:import\s+(?:\w+\s+)?)?"([^"]+)"/g;
const IMPORT_RUST = /(?:^|\n)\s*use\s+([A-Za-z0-9_:{}*,\s]+);/g;
const IMPORT_JAVA = /(?:^|\n)\s*import\s+(?:static\s+)?([A-Za-z0-9_.$*]+)\s*;/g;
const IMPORT_KOTLIN = /(?:^|\n)\s*import\s+([A-Za-z0-9_.`*]+)/g;
const IMPORT_SWIFT = /(?:^|\n)\s*import\s+(?:(?:class|struct|enum|protocol|typealias|func|var)\s+)?([A-Za-z_][\w.]*)/g;

const CREATE_TABLE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z_][\w.]*)["'`]?/gi;
const PRISMA_MODEL = /(?:^|\n)\s*model\s+([A-Za-z_][\w]*)\s*\{/g;
const PRISMA_RELATION = /(?:^|\n)\s*([A-Za-z_][\w]*)\s+[A-Za-z_][\w]*(?:\[\])?\s+@relation\b/g;
const DRIZZLE_TABLE = /(?:pgTable|sqliteTable|mysqlTable|mssqlTable)\s*\(\s*['"]([^'"]+)['"]/g;

const EXPRESS_ROUTE = /\b(?:app|router|server)\.(get|post|put|patch|delete|options|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/gi;
const FASTAPI_ROUTE = /@(?:app|router)\.(get|post|put|patch|delete|options|head)\s*\(\s*['"]([^'"]+)['"]/gi;
const FLASK_ROUTE = /@(?:app|bp|blueprint)\.route\s*\(\s*['"]([^'"]+)['"]/gi;
const SVELTE_METHOD = /(?:^|\n)\s*export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g;
const NEST_CONTROLLER = /@Controller\s*\(\s*['"`]([^'"`]*)['"`]\s*\)/g;
const NEST_METHOD = /@(Get|Post|Put|Patch|Delete|Options|Head|All)\s*\(\s*['"`]?([^'"`)]*)['"`]?\s*\)/gi;
const DJANGO_PATH = /(?:path|re_path|url)\s*\(\s*r?['"`]([^'"`]+)['"`]/g;
const OPENAPI_PATH = /(?:^|\n)\s*['"`]?(\/[A-Za-z0-9_{}\/:-]*)['"`]?\s*:\s*\{/g;
const OPENAPI_OPERATION = /(?:^|\n)\s*(get|post|put|patch|delete|options|head)\s*:\s*\{/gi;

const ENV_KEY = /^(?:export\s+)?([A-Za-z_][\w]*)\s*=/gm;
const IDENT = /\b([A-Za-z_][\w]{1,80})\b/g;

const CONFIG_BASENAMES = new Set([
	'.env',
	'.env.example',
	'.env.sample',
	'.env.local',
	'.env.development',
	'.env.production',
	'tsconfig.json',
	'jsconfig.json',
	'pyproject.toml',
	'cargo.toml',
	'go.mod',
	'docker-compose.yml',
	'docker-compose.yaml',
	'dockerfile',
	'Makefile',
	'makefile',
]);

export function isConfigPath(filePath: string): boolean {
	const base = baseName(filePath);
	const lower = base.toLowerCase();
	if (CONFIG_BASENAMES.has(base) || CONFIG_BASENAMES.has(lower)) {
		return true;
	}
	return lower.startsWith('.env') || lower.endsWith('.config.js') || lower.endsWith('.config.ts') || lower.endsWith('.config.mjs');
}

export function extractIntelligence(
	filePath: string,
	content: string,
	language: string,
	definedSymbols: readonly ExtractedSymbol[],
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
	astRefs?: readonly ExtractedRef[],
): IntelligenceExtras {
	const imports = extractImports(filePath, content, language, knownPaths, aliases);
	const codeRefs = astRefs && astRefs.length > 0
		? [...astRefs]
		: extractRefs(content, definedSymbols);
	// Environment reads and frontend API calls are refs too, so the same lane finds them.
	const apiCallRefs: ExtractedRef[] = extractApiCalls(content).map(call => ({ name: `${call.method} ${call.path}`, kind: 'api-call', startLine: call.startLine }));
	const refs = [...codeRefs.slice(0, 320), ...extractEnvUsage(content), ...apiCallRefs];
	const schema = extractSchemaSymbols(filePath, content);
	const endpointSymbols = extractEndpointSymbols(filePath, content);
	const env = extractEnvSymbols(filePath, content);
	const config = extractConfig(filePath, content);
	const extraSymbols = [...componentSymbols(filePath, content), ...schema.symbols, ...endpointSymbols.symbols, ...env.symbols, ...config.symbols].slice(0, 260).concat(tokenSymbols(filePath, content));
	const extraChunks = withEmbeddings(
		[...schema.chunks, ...endpointSymbols.chunks, ...env.chunks, ...config.chunks].slice(0, 60).map(chunk => ({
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
	const resolveSpec = (specifier: string) => resolveImport(filePath, specifier, knownPaths, aliases);
	const endpoints = extractEndpoints(filePath, content, language, resolveSpec).map(endpoint => ({
		...endpoint,
		handlerLine: endpoint.handlerLine || definedSymbols.find(symbol => symbol.name === endpoint.handler.split('.').pop())?.startLine || 0,
	}));
	const packages = isManifestPath(filePath) ? extractPackages(filePath, content) : [];
	const dbColumns = extractColumns(filePath, content, language);
	return { imports, refs, extraSymbols, extraChunks, packages, endpoints, dbColumns };
}

/** `export ... from` makes the file a barrel for its target; `require(` and `import(` are dynamic edges. */
function jsImportKind(statement: string): string {
	const head = statement.replace(/^\s+/, '');
	if (/^export\b/.test(head)) {
		return 'reexport';
	}
	if (/^import\s*(?:type\s+)?(?:[\w*{$]|['"])/.test(head) && !/^import\s*\(/.test(head)) {
		return 'import';
	}
	return /(?:require|import)\s*\(/.test(head) ? 'dynamic' : 'import';
}

export function extractImports(
	filePath: string,
	content: string,
	language: string,
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
): ExtractedImport[] {
	const out: ExtractedImport[] = [];
	const seen = new Set<string>();
	const push = (imported: string, kind: string, startLine: number) => {
		const trimmed = imported.trim();
		// A module specifier is one line; a span with line breaks is code the pattern ran across (and the server drops it).
		if (!trimmed || trimmed.length > 260 || /[\r\n]/.test(trimmed)) {
			return;
		}
		const key = `${kind}:${trimmed}:${startLine}`;
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		out.push({
			imported: trimmed,
			resolved: resolveImport(filePath, trimmed, knownPaths, aliases),
			kind,
			startLine,
		});
	};

	if (language === 'svelte' || language === 'vue') {
		for (const match of content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
			const body = match[1] ?? '';
			const bodyStart = (match.index ?? 0) + match[0].indexOf(body);
			for (const imp of body.matchAll(IMPORT_JS)) {
				push(imp[1], jsImportKind(imp[0]), lineOf(content, bodyStart + (imp.index ?? 0)));
			}
		}
	} else if (language === 'typescript' || language === 'javascript' || language === '') {
		for (const match of content.matchAll(IMPORT_JS)) {
			push(match[1], jsImportKind(match[0]), lineOf(content, match.index ?? 0));
		}
	}
	if (language === 'python' || language === '') {
		for (const match of content.matchAll(IMPORT_PY)) {
			push(match[1] || match[2] || '', 'import', lineOf(content, match.index ?? 0));
		}
	}
	if (language === 'go') {
		for (const match of content.matchAll(IMPORT_GO)) {
			push(match[1], 'import', lineOf(content, match.index ?? 0));
		}
	}
	if (language === 'rust') {
		for (const match of content.matchAll(IMPORT_RUST)) {
			const name = (match[1] || '').split('::')[0]?.trim();
			if (name) {
				push(name, 'use', lineOf(content, match.index ?? 0));
			}
		}
	}
	if (language === 'java') {
		for (const match of content.matchAll(IMPORT_JAVA)) {
			push(match[1], 'import', lineOf(content, match.index ?? 0));
		}
	}
	if (language === 'kotlin') {
		for (const match of content.matchAll(IMPORT_KOTLIN)) {
			push(match[1], 'import', lineOf(content, match.index ?? 0));
		}
	}
	if (language === 'swift') {
		for (const match of content.matchAll(IMPORT_SWIFT)) {
			push(match[1], 'import', lineOf(content, match.index ?? 0));
		}
	}
	return out.slice(0, 200);
}

export function extractRefs(content: string, definedSymbols: readonly ExtractedSymbol[]): ExtractedRef[] {
	const defined = new Set(definedSymbols.map(symbol => symbol.name));
	const counts = new Map<string, { count: number; line: number }>();
	for (const match of content.matchAll(IDENT)) {
		const name = match[1];
		if (!name || defined.has(name) || isKeyword(name) || name.length < 3) {
			continue;
		}
		const existing = counts.get(name);
		const line = lineOf(content, match.index ?? 0);
		if (!existing) {
			counts.set(name, { count: 1, line });
		} else {
			existing.count++;
		}
	}
	const refs: ExtractedRef[] = [];
	for (const [name, info] of counts) {
		if (info.count < 1) {
			continue;
		}
		// Keep likely symbol references: PascalCase, camelCase callsites, or snake_case APIs.
		if (!/[A-Z]/.test(name) && !name.includes('_') && info.count < 2) {
			continue;
		}
		refs.push({ name, kind: 'ref', startLine: info.line });
	}
	return refs.slice(0, 400);
}

export function resolveImport(
	fromPath: string,
	specifier: string,
	knownPaths?: ReadonlySet<string>,
	aliases?: AliasResolver,
): string {
	return resolveWithAliases(fromPath, specifier, knownPaths, aliases);
}

function extractSchemaSymbols(filePath: string, content: string): { symbols: ExtractedSymbol[]; chunks: Array<{ symbol: string; startLine: number; text: string }> } {
	const symbols: ExtractedSymbol[] = [];
	const chunks: Array<{ symbol: string; startLine: number; text: string }> = [];
	const push = (name: string, kind: string, index: number, snippet: string) => {
		const startLine = lineOf(content, index);
		symbols.push({ name, kind, startLine, endLine: startLine });
		chunks.push({ symbol: name, startLine, text: snippet.slice(0, 1_200) });
	};
	for (const match of content.matchAll(CREATE_TABLE)) {
		push(match[1], 'table', match.index ?? 0, match[0]);
	}
	for (const match of content.matchAll(PRISMA_MODEL)) {
		push(match[1], 'model', match.index ?? 0, match[0]);
	}
	for (const match of content.matchAll(DRIZZLE_TABLE)) {
		push(match[1], 'table', match.index ?? 0, match[0]);
	}
	for (const match of content.matchAll(PRISMA_RELATION)) {
		push(match[1], 'relation', match.index ?? 0, match[0]);
	}
	return { symbols, chunks };
}

function extractEndpointSymbols(filePath: string, content: string): { symbols: ExtractedSymbol[]; chunks: Array<{ symbol: string; startLine: number; text: string }> } {
	const symbols: ExtractedSymbol[] = [];
	const chunks: Array<{ symbol: string; startLine: number; text: string }> = [];
	const push = (method: string, route: string, index: number, snippet: string) => {
		const name = `${method.toUpperCase()} ${route || '/'}`.trim();
		const startLine = lineOf(content, index);
		symbols.push({ name, kind: 'endpoint', startLine, endLine: startLine });
		chunks.push({ symbol: name, startLine, text: snippet.slice(0, 1_200) });
	};
	for (const match of content.matchAll(EXPRESS_ROUTE)) {
		push(match[1], match[2], match.index ?? 0, match[0]);
	}
	for (const match of content.matchAll(FASTAPI_ROUTE)) {
		push(match[1], match[2], match.index ?? 0, match[0]);
	}
	for (const match of content.matchAll(FLASK_ROUTE)) {
		push('ROUTE', match[1], match.index ?? 0, match[0]);
	}
	const normalized = filePath.replace(/\\/g, '/');
	if (/(?:^|\/)\+server\.(ts|js)$/.test(normalized) || /(?:^|\/)route\.(ts|js)$/.test(normalized)) {
		for (const match of content.matchAll(SVELTE_METHOD)) {
			const route = fileRouteHint(normalized);
			push(match[1], route, match.index ?? 0, match[0]);
		}
	}

	let nestPrefix = '';
	for (const match of content.matchAll(NEST_CONTROLLER)) {
		nestPrefix = match[1] || '';
		const startLine = lineOf(content, match.index ?? 0);
		symbols.push({ name: `CONTROLLER /${nestPrefix}`.replace(/\/+/g, '/'), kind: 'endpoint', startLine, endLine: startLine });
	}
	for (const match of content.matchAll(NEST_METHOD)) {
		const route = [nestPrefix, match[2] || ''].filter(Boolean).join('/').replace(/\/+/g, '/');
		push(match[1], `/${route}`.replace(/\/+/g, '/'), match.index ?? 0, match[0]);
	}

	if (/(?:urls|urlpatterns|urls\.py)$/.test(normalized) || content.includes('urlpatterns')) {
		for (const match of content.matchAll(DJANGO_PATH)) {
			push('ROUTE', match[1], match.index ?? 0, match[0]);
		}
	}

	if (/\.(ya?ml|json)$/.test(normalized) || content.includes('openapi') || content.includes('swagger')) {
		const pathHits = [...content.matchAll(OPENAPI_PATH)].slice(0, 80);
		for (const match of pathHits) {
			const route = match[1];
			if (!route || route.length < 2) {
				continue;
			}
			push('PATH', route, match.index ?? 0, match[0]);
		}
		for (const match of content.matchAll(OPENAPI_OPERATION)) {
			push(match[1], '(openapi)', match.index ?? 0, match[0]);
		}
	}
	return { symbols, chunks };
}

function extractEnvSymbols(filePath: string, content: string): { symbols: ExtractedSymbol[]; chunks: Array<{ symbol: string; startLine: number; text: string }> } {
	const base = baseName(filePath).toLowerCase();
	if (!base.startsWith('.env') && !base.endsWith('.env') && base !== 'env.example') {
		return { symbols: [], chunks: [] };
	}
	const symbols: ExtractedSymbol[] = [];
	const chunks: Array<{ symbol: string; startLine: number; text: string }> = [];
	for (const match of content.matchAll(ENV_KEY)) {
		const name = match[1];
		if (!name || name.startsWith('#')) {
			continue;
		}
		const startLine = lineOf(content, match.index ?? 0);
		symbols.push({ name, kind: 'env-key', startLine, endLine: startLine });
		chunks.push({ symbol: name, startLine, text: `${name}=` });
	}
	return { symbols: symbols.slice(0, 200), chunks: chunks.slice(0, 80) };
}

function fileRouteHint(filePath: string): string {
	const parts = filePath.split('/');
	const cut = parts.findIndex(part => part.startsWith('+') || part === 'route.ts' || part === 'route.js');
	const routeParts = cut > 0 ? parts.slice(0, cut) : parts.slice(0, -1);
	const filtered = routeParts.filter(part => part !== 'routes' && part !== 'app' && part !== 'src' && part !== 'pages' && !part.startsWith('('));
	return `/${filtered.join('/')}`.replace(/\/+/g, '/') || '/';
}

function lineOf(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < content.length; i++) {
		if (content[i] === '\n') {
			line++;
		}
	}
	return line;
}

function baseName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	return slash === -1 ? normalized : normalized.slice(slash + 1);
}

function isKeyword(name: string): boolean {
	return KEYWORDS.has(name);
}

const KEYWORDS = new Set([
	'abstract', 'arguments', 'async', 'await', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
	'continue', 'debugger', 'default', 'delete', 'do', 'double', 'else', 'enum', 'eval', 'export', 'extends', 'false',
	'final', 'finally', 'float', 'for', 'function', 'goto', 'if', 'implements', 'import', 'in', 'instanceof', 'int',
	'interface', 'let', 'long', 'native', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'short',
	'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try', 'typeof', 'var',
	'void', 'volatile', 'while', 'with', 'yield', 'from', 'as', 'of', 'type', 'namespace', 'module', 'require',
	'def', 'elif', 'except', 'lambda', 'pass', 'raise', 'with', 'None', 'True', 'False', 'and', 'or', 'not', 'is',
	'self', 'cls', 'fn', 'mut', 'pub', 'use', 'mod', 'crate', 'impl', 'trait', 'where', 'match', 'loop', 'move',
]);
