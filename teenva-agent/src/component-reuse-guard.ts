/**
 * Standalone-runtime twin of the editor's component-reuse guard (5.6.F1).
 * Blocks a create once when the new file looks like an indexed component; the repeat goes through.
 * Switch: `TEENVA_COMPONENT_REUSE=0`.
 */

import { workspaceComponentCatalog } from './components-tool.ts';
import { componentReuseEnabled, newComponentFromWrite, reuseNudge, type CatalogEntry } from './components.ts';
import { TtlCache } from './ttl-cache.ts';
import type { TeenvaHost } from './types.ts';

const CATALOG_TTL_MS = 30_000;
const CATALOG_TIMEOUT_MS = 2_500;

const catalogCache = new TtlCache<CatalogEntry[]>(CATALOG_TTL_MS);

/** For tests. */
export function clearComponentReuseCatalogCache(root?: string): void {
	catalogCache.clear(root);
}

async function catalogFor(host: TeenvaHost): Promise<CatalogEntry[]> {
	return catalogCache.get(host.workspaceRoot, () => workspaceComponentCatalog(host));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
	return new Promise(resolve => {
		const timer = setTimeout(() => resolve(undefined), ms);
		promise.then(
			value => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(undefined);
			},
		);
	});
}

function normalizeRelative(filePath: string, root: string): string {
	let value = filePath.replace(/\\/g, '/');
	const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '');
	if (prefix && (value === prefix || value.startsWith(`${prefix}/`))) {
		value = value.slice(prefix.length).replace(/^\//, '');
	}
	return value.replace(/^\.\//, '');
}

/**
 * Remembers which create paths already got the nudge in this run.
 * Call `blockCreate` before writing a new UI file; a returned string means refuse the write once.
 */
export class ComponentReuseGuard {
	private readonly shown = new Set<string>();

	/** Override the catalog loader in tests. */
	catalogProvider?: (host: TeenvaHost) => Promise<CatalogEntry[]>;

	async blockCreate(host: TeenvaHost, filePath: string, content: string): Promise<string | undefined> {
		try {
			if (!componentReuseEnabled()) {
				return undefined;
			}
			const relative = normalizeRelative(filePath, host.workspaceRoot);
			if (!relative || relative.startsWith('..') || this.shown.has(relative)) {
				return undefined;
			}
			if (!newComponentFromWrite(relative, content)) {
				return undefined;
			}
			const load = this.catalogProvider ? this.catalogProvider(host) : catalogFor(host);
			const catalog = await withTimeout(load, CATALOG_TIMEOUT_MS);
			if (!catalog || catalog.length === 0) {
				return undefined;
			}
			const text = reuseNudge(relative, content, catalog);
			if (text) {
				this.shown.add(relative);
				return text;
			}
		} catch {
			// Advice only: never fail a write because the check threw.
		}
		return undefined;
	}
}
