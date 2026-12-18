/**
 * `find_components` (5.2.F2): lists the workspace's UI components with props and importer counts.
 * Reads the workspace through the host, so it works in the standalone runtime and the editor loop alike.
 */

import { extractImports } from './code-index/intelligence.ts';
import { languageOf } from './code-index/extract.ts';
import {
	buildComponentCatalog,
	extractComponents,
	filterCatalog,
	formatComponentCatalog,
	type CatalogEntry,
	type CatalogFileInput,
} from './components.ts';
import type { TeenvaHost, ToolOutcome } from './types.ts';

const UI_FILE = /\.(?:tsx|jsx|svelte|vue|ts|js)$/i;
const SKIP_DIR = /(?:^|\/)(?:node_modules|dist|build|out|\.next|\.svelte-kit|coverage|\.git|\.teenva)\//;
const MAX_FILES = 4_000;
const MAX_FILE_CHARS = 300_000;

function normalize(filePath: string, root: string): string {
	let value = filePath.replace(/\\/g, '/');
	const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '');
	if (prefix && value.startsWith(`${prefix}/`)) {
		value = value.slice(prefix.length + 1);
	}
	return value.replace(/^\.\//, '');
}

function moduleKey(filePath: string): string {
	return filePath.replace(/\.(?:tsx?|jsx?|mjs|cjs|svelte|vue)$/, '').replace(/\/index$/, '');
}

/** Resolves `@/x`, `~/x`, `$lib/x` and `src/x` style aliases by suffix when the index resolver could not. */
function resolveLoose(specifier: string, byModule: ReadonlyMap<string, string>): string {
	const stripped = specifier.replace(/^(?:@\/|~\/|\$lib\/|\$app\/|#\/|src\/|@src\/|\.\.?\/)+/, '').replace(/\.(?:tsx?|jsx?|svelte|vue)$/, '');
	if (!stripped || stripped === specifier) {
		return '';
	}
	for (const [key, filePath] of byModule) {
		if (key === stripped || key.endsWith(`/${stripped}`)) {
			return filePath;
		}
	}
	return '';
}

/** Catalog of the host's workspace, importer counts from the files' own imports. */
export async function workspaceComponentCatalog(host: TeenvaHost): Promise<CatalogEntry[]> {
	const listed = (await host.listFiles()).slice(0, MAX_FILES * 3);
	const files = listed
		.map(file => ({ path: normalize(file.path, host.workspaceRoot), content: file.content }))
		.filter(file => UI_FILE.test(file.path) && !SKIP_DIR.test(`${file.path}`))
		.slice(0, MAX_FILES);
	const known = new Set(files.map(file => file.path));
	const byModule = new Map(files.map(file => [moduleKey(file.path), file.path] as const));
	const inputs: CatalogFileInput[] = files.map(file => {
		const content = file.content.length > MAX_FILE_CHARS ? file.content.slice(0, MAX_FILE_CHARS) : file.content;
		const components = extractComponents(file.path, content);
		let imports: string[] = [];
		try {
			imports = extractImports(file.path, content, languageOf(file.path), known)
				.map(entry => (entry.resolved && known.has(entry.resolved) ? entry.resolved : resolveLoose(entry.imported, byModule) || entry.resolved))
				.filter(Boolean);
		} catch {
			imports = [];
		}
		return { path: file.path, components, imports };
	});
	return buildComponentCatalog(inputs);
}

/** Tool entry point. Read-only. */
export async function findComponentsTool(input: Record<string, unknown>, host: TeenvaHost): Promise<ToolOutcome> {
	const query = typeof input.query === 'string' ? input.query.trim().slice(0, 200) : undefined;
	const dir = typeof input.dir === 'string' ? input.dir.trim().slice(0, 300) : undefined;
	const requested = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.floor(input.limit) : 30;
	const limit = Math.max(1, Math.min(200, requested));
	const catalog = await workspaceComponentCatalog(host);
	const matches = filterCatalog(catalog, { query, dir });
	if (catalog.length === 0) {
		return { success: true, output: 'No components found. Components are PascalCase functions returning JSX (.tsx/.jsx), .svelte or .vue files, or Angular @Component classes.' };
	}
	return {
		success: true,
		output: formatComponentCatalog(matches, { limit, total: matches.length }),
	};
}
