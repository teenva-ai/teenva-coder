/**
 * HTTP endpoint rows with their handler, router prefix and request/response models, and the frontend calls
 * that hit them. FastAPI, Flask, Express, NestJS, SvelteKit and Next route files.
 * A router mounted under a prefix in another file is a MOUNT row that points at the router's file; `composeRoute`
 * joins the prefixes when the endpoints are listed.
 */

import { matchingBracket, splitTopLevel } from './schema-extract.ts';
import type { ExtractedEndpoint } from './types.ts';

export type SpecifierResolver = (specifier: string) => string;

const HTTP_VERBS = 'get|post|put|patch|delete|options|head';
const PY_BUILTIN_TYPES = new Set(['str', 'int', 'float', 'bool', 'bytes', 'dict', 'list', 'set', 'tuple', 'Any', 'None', 'Optional', 'Request', 'Response', 'Session', 'Depends', 'UploadFile', 'File', 'Form', 'Query', 'Path', 'Header', 'Cookie', 'BackgroundTasks', 'HTTPException']);

function lineOf(content: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < content.length; i++) {
		if (content.charCodeAt(i) === 10) {
			line++;
		}
	}
	return line;
}

function joinRoute(...parts: string[]): string {
	const joined = parts.filter(Boolean).join('/').replace(/\/+/g, '/');
	const rooted = joined.startsWith('/') ? joined : `/${joined}`;
	return rooted.length > 1 ? rooted.replace(/\/$/, '') : rooted;
}

function row(partial: Partial<ExtractedEndpoint> & { method: string; route: string; startLine: number }): ExtractedEndpoint {
	return { handler: '', handlerLine: 0, requestModel: '', responseModel: '', ...partial };
}

/** Local name to imported module, for `from a import b as c`, `import a as b`, `import x from './y'` and `require`. */
function importedNames(content: string, language: string): Map<string, { module: string; member: string }> {
	const map = new Map<string, { module: string; member: string }>();
	if (language === 'python') {
		for (const match of content.matchAll(/^\s*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n]+)/gm)) {
			for (const item of match[2].replace(/[()]/g, '').split(',')) {
				const parsed = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
				if (parsed) {
					map.set(parsed[2] ?? parsed[1], { module: match[1], member: parsed[1] });
				}
			}
		}
		for (const match of content.matchAll(/^\s*import\s+([.\w]+)(?:\s+as\s+(\w+))?/gm)) {
			map.set(match[2] ?? match[1].split('.')[0], { module: match[1], member: '' });
		}
		return map;
	}
	for (const match of content.matchAll(/import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\}\s*)?from\s*['"]([^'"]+)['"]/g)) {
		if (match[1]) {
			map.set(match[1], { module: match[3], member: 'default' });
		}
		for (const item of (match[2] ?? '').split(',')) {
			const parsed = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
			if (parsed) {
				map.set(parsed[2] ?? parsed[1], { module: match[3], member: parsed[1] });
			}
		}
	}
	for (const match of content.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
		map.set(match[1], { module: match[2], member: 'default' });
	}
	return map;
}

function resolveRouterFile(expression: string, names: Map<string, { module: string; member: string }>, resolve: SpecifierResolver | undefined): string {
	if (!resolve) {
		return '';
	}
	const [first, second] = expression.split('.');
	const entry = names.get(first);
	if (!entry) {
		return '';
	}
	// `from pkg import items` then `items.router`: the module may be pkg.items. `from pkg.items import router` is pkg.items.
	const candidates = entry.member && entry.member !== 'default' && !second
		? [entry.module]
		: [entry.module + (entry.module.endsWith('.') ? '' : '.') + entry.member, entry.module];
	const tried: string[] = [];
	for (const candidate of candidates) {
		const specifier = entry.member === 'default' ? entry.module : candidate;
		const hit = resolve(specifier);
		if (hit) {
			return hit;
		}
		tried.push(specifier);
	}
	// The router's file may not be indexed yet. Keep the specifiers so the store can resolve them once it is.
	return tried.length > 0 ? `${UNRESOLVED_MOUNT}${tried.join('|')}` : '';
}

/** Prefix of a MOUNT handler that names import specifiers still to resolve, not a file path. */
export const UNRESOLVED_MOUNT = 'spec:';

export function extractEndpoints(filePath: string, content: string, language: string, resolve?: SpecifierResolver): ExtractedEndpoint[] {
	const out: ExtractedEndpoint[] = [];
	const normalized = filePath.replace(/\\/g, '/');
	if (language === 'python') {
		out.push(...pythonEndpoints(content, resolve));
	}
	if (language === 'typescript' || language === 'javascript') {
		out.push(...nodeEndpoints(normalized, content, resolve));
	}
	return out.slice(0, 300);
}

// Python ---------------------------------------------------------------------------------------------------------

function pythonEndpoints(content: string, resolve?: SpecifierResolver): ExtractedEndpoint[] {
	const out: ExtractedEndpoint[] = [];
	const prefixes = new Map<string, string>();
	for (const match of content.matchAll(/(\w+)\s*=\s*(?:fastapi\.)?APIRouter\s*\(([^)]*)\)/g)) {
		const prefix = /prefix\s*=\s*['"]([^'"]*)['"]/.exec(match[2])?.[1];
		if (prefix) {
			prefixes.set(match[1], prefix);
		}
	}
	for (const match of content.matchAll(/(\w+)\s*=\s*Blueprint\s*\(([^)]*)\)/g)) {
		const prefix = /url_prefix\s*=\s*['"]([^'"]*)['"]/.exec(match[2])?.[1];
		if (prefix) {
			prefixes.set(match[1], prefix);
		}
	}
	const decorated = new RegExp(`@(\\w+)\\.(${HTTP_VERBS}|route|api_route)\\s*\\(\\s*(?:path\\s*=\\s*)?['"]([^'"]*)['"]([^)]*)\\)\\s*\\n(?:\\s*@[^\\n]+\\n)*\\s*(?:async\\s+)?def\\s+(\\w+)\\s*\\(([^)]*)\\)\\s*(?:->\\s*([^:\\n]+))?:`, 'gi');
	for (const match of content.matchAll(decorated)) {
		const [, owner, verb, route, decoratorArgs, handler, params, returnType] = match;
		let method = verb.toUpperCase();
		if (verb === 'route' || verb === 'api_route') {
			const methods = /methods\s*=\s*\[([^\]]*)\]/.exec(decoratorArgs)?.[1];
			method = methods ? [...methods.matchAll(/['"](\w+)['"]/g)].map(item => item[1].toUpperCase()).join('|') || 'ROUTE' : 'ROUTE';
		}
		const responseModel = /response_model\s*=\s*([\w.\[\], ]+?)\s*(?:,|$)/.exec(decoratorArgs)?.[1]?.trim() ?? returnType?.trim().replace(/^['"]|['"]$/g, '') ?? '';
		const requestModel = splitTopLevel(params).map(param => /^\w+\s*:\s*([A-Z]\w*)\s*(?:=|$)/.exec(param)?.[1] ?? '').find(name => name && !PY_BUILTIN_TYPES.has(name)) ?? '';
		const handlerIndex = (match.index ?? 0) + match[0].indexOf(`def ${handler}`);
		out.push(row({
			method,
			route: joinRoute(prefixes.get(owner) ?? '', route),
			handler,
			handlerLine: lineOf(content, handlerIndex),
			requestModel,
			responseModel: responseModel === 'None' ? '' : responseModel,
			startLine: lineOf(content, match.index ?? 0),
		}));
	}
	const names = importedNames(content, 'python');
	for (const match of content.matchAll(/\.include_router\s*\(\s*([\w.]+)([^)]*)\)/g)) {
		const prefix = /prefix\s*=\s*['"]([^'"]*)['"]/.exec(match[2])?.[1] ?? '';
		out.push(row({ method: 'MOUNT', route: joinRoute(prefix), handler: resolveRouterFile(match[1], names, resolve), startLine: lineOf(content, match.index ?? 0) }));
	}
	for (const match of content.matchAll(/\.register_blueprint\s*\(\s*([\w.]+)([^)]*)\)/g)) {
		const prefix = /url_prefix\s*=\s*['"]([^'"]*)['"]/.exec(match[2])?.[1] ?? '';
		out.push(row({ method: 'MOUNT', route: joinRoute(prefix), handler: resolveRouterFile(match[1], names, resolve), startLine: lineOf(content, match.index ?? 0) }));
	}
	return out;
}

// JavaScript and TypeScript --------------------------------------------------------------------------------------

function nodeEndpoints(filePath: string, content: string, resolve?: SpecifierResolver): ExtractedEndpoint[] {
	const out: ExtractedEndpoint[] = [];
	const names = importedNames(content, 'typescript');
	const expressRoute = new RegExp(`\\b(app|router|server|\\w+Router)\\.(${HTTP_VERBS}|all)\\s*\\(\\s*['"\`]([^'"\`]+)['"\`]\\s*,`, 'gi');
	for (const match of content.matchAll(expressRoute)) {
		const after = content.slice((match.index ?? 0) + match[0].length).split('\n')[0];
		const inline = /=>|\bfunction\b/.test(after);
		const args = splitTopLevel(inline ? after.slice(0, after.search(/=>|\bfunction\b/)) : after.replace(/\)\s*;?\s*$/, ''));
		const candidate = (inline ? args.filter(arg => /^[A-Za-z_$][\w$.]*$/.test(arg)).at(-1) : args.at(-1)) ?? '';
		const handler = inline ? '(inline)' : /^[A-Za-z_$][\w$.]*$/.test(candidate) ? candidate : '';
		out.push(row({ method: match[2].toUpperCase(), route: joinRoute(match[3]), handler, handlerLine: inline ? lineOf(content, match.index ?? 0) : 0, startLine: lineOf(content, match.index ?? 0) }));
	}
	for (const match of content.matchAll(/\b(?:app|router|server)\.use\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(?:[\w.]+\s*,\s*)*([\w.]+)\s*\)/g)) {
		out.push(row({ method: 'MOUNT', route: joinRoute(match[1]), handler: resolveRouterFile(match[2], names, resolve), startLine: lineOf(content, match.index ?? 0) }));
	}
	// NestJS: @Controller('prefix') class with @Get(':id') methods.
	for (const controller of content.matchAll(/@Controller\s*\(\s*(?:['"`]([^'"`]*)['"`])?[^)]*\)\s*(?:export\s+)?(?:default\s+)?class\s+\w+[^{]*\{/g)) {
		const prefix = controller[1] ?? '';
		const open = (controller.index ?? 0) + controller[0].length - 1;
		const close = matchingBracket(content, open);
		const body = content.slice(open + 1, close < 0 ? content.length : close);
		const baseLine = lineOf(content, open);
		for (const method of body.matchAll(/@(Get|Post|Put|Patch|Delete|Options|Head|All)\s*\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)\s*(?:@\w+\s*(?:\([^)]*\))?\s*)*(?:public\s+|async\s+)*(\w+)\s*\(/g)) {
			// Parameters carry their own parentheses (`@Param('id') id: string`), so find the closing one by depth.
			const paramsOpen = (method.index ?? 0) + method[0].length - 1;
			const paramsClose = matchingBracket(body, paramsOpen);
			if (paramsClose < 0) {
				continue;
			}
			const params = body.slice(paramsOpen + 1, paramsClose);
			const tail = /^\s*(?::\s*(?:Promise<)?([\w.<>\[\]]+?)>?)?\s*[{\n]/.exec(body.slice(paramsClose + 1));
			const bodyParam = /@Body\s*\([^)]*\)\s*\w+\s*:\s*(\w+)/.exec(params)?.[1] ?? '';
			const returned = tail?.[1] ?? '';
			out.push(row({
				method: method[1].toUpperCase(),
				route: joinRoute(prefix, method[2] ?? ''),
				handler: method[3],
				handlerLine: baseLine + lineOf(body, (method.index ?? 0) + method[0].lastIndexOf(method[3])) - 1,
				requestModel: bodyParam,
				responseModel: returned && !['void', 'any'].includes(returned) ? returned : '',
				startLine: baseLine + lineOf(body, method.index ?? 0) - 1,
			}));
		}
	}
	// SvelteKit +server.ts and Next route.ts: exported GET, POST, ...
	if (/(?:^|\/)\+server\.(?:ts|js)$/.test(filePath) || /(?:^|\/)route\.(?:ts|js)$/.test(filePath)) {
		for (const match of content.matchAll(/export\s+(?:async\s+)?(?:function\s+|const\s+)(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g)) {
			out.push(row({ method: match[1], route: fileRoute(filePath), handler: match[1], handlerLine: lineOf(content, match.index ?? 0), startLine: lineOf(content, match.index ?? 0) }));
		}
	}
	return out;
}

function fileRoute(filePath: string): string {
	const parts = filePath.split('/');
	const cut = parts.findIndex(part => part.startsWith('+') || part === 'route.ts' || part === 'route.js');
	const routeParts = (cut > 0 ? parts.slice(0, cut) : parts.slice(0, -1))
		.filter(part => !['routes', 'app', 'src', 'pages'].includes(part) && !part.startsWith('('))
		.map(part => part.replace(/^\[\.{3}(\w+)\]$/, '{$1}').replace(/^\[(\w+)\]$/, '{$1}'));
	return joinRoute(...routeParts);
}

// Route matching -------------------------------------------------------------------------------------------------

/** A route with every parameter segment replaced by `*`, so `/users/{id}`, `/users/:id` and `/users/${id}` agree. */
export function routeKey(route: string): string {
	return route
		.split('?')[0]
		.split('/')
		.filter(Boolean)
		.map(segment => /^(?::\w+|\{[^}]*\}|<[^>]*>|\$\{[^}]*\}|\*)$/.test(segment) || /\$\{|\{[^}]*\}/.test(segment) ? '*' : segment.toLowerCase())
		.join('/');
}

/** Does a client path hit this endpoint route? The client may carry a mount prefix the route lacks, so a suffix match counts. */
export function routeMatches(endpointRoute: string, callPath: string): boolean {
	const endpoint = routeKey(endpointRoute).split('/').filter(Boolean);
	const call = routeKey(callPath).split('/').filter(Boolean);
	if (endpoint.length === 0 || call.length < endpoint.length) {
		return false;
	}
	const tail = call.slice(call.length - endpoint.length);
	return endpoint.every((segment, index) => segment === '*' || tail[index] === '*' || segment === tail[index]);
}

/** The endpoint's route with the prefixes of every router mounted above it. */
export function composeRoute(route: string, mounts: readonly string[]): string {
	return joinRoute(...mounts, route);
}

// Frontend calls -------------------------------------------------------------------------------------------------

export interface ApiCall {
	method: string;
	path: string;
	startLine: number;
}

const CALL_PATTERNS: Array<{ pattern: RegExp; method: (match: RegExpExecArray) => string; path: (match: RegExpExecArray) => string }> = [
	{ pattern: /\b(?:axios|http|api|client|ky|\$http|this\.http|httpClient)\.(get|post|put|patch|delete|head)\s*(?:<[^>]*>)?\s*\(\s*(['"`])([^'"`]+)\2/g, method: m => m[1].toUpperCase(), path: m => m[3] },
	{ pattern: /\b(?:\$fetch|fetch|useFetch|apiFetch)\s*\(\s*(['"`])([^'"`]+)\1\s*(?:,\s*\{([^}]*)\})?/g, method: m => /method\s*:\s*['"`](\w+)/i.exec(m[3] ?? '')?.[1]?.toUpperCase() ?? 'GET', path: m => m[2] },
];

/** Frontend calls to an HTTP path, for the call-to-endpoint map. Only paths that look like server routes. */
export function extractApiCalls(content: string): ApiCall[] {
	const out: ApiCall[] = [];
	const seen = new Set<string>();
	for (const { pattern, method, path } of CALL_PATTERNS) {
		for (const match of content.matchAll(pattern)) {
			const raw = path(match);
			const stripped = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\$\{[^}]*\}(?=\/)/, '');
			if (!stripped.startsWith('/') || stripped.length < 2 || /\.(?:png|jpg|svg|css|js|json|html)(?:\?|$)/i.test(stripped)) {
				continue;
			}
			const key = `${method(match)} ${stripped}:${lineOf(content, match.index ?? 0)}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			out.push({ method: method(match), path: stripped.split('?')[0], startLine: lineOf(content, match.index ?? 0) });
		}
	}
	return out.slice(0, 80);
}
