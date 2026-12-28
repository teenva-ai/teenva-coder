import { buildPathCatalog, conventionCandidates, parseHeritage, type PathCatalog } from '../code-index/expand.ts';
import { isNotable, type IndexSource } from './index-source.ts';
import { ByteCache } from './limits.ts';
import { stored, type MemoryStore } from './store.ts';

export type LinkKind = 'imports' | 'calls' | 'extends' | 'handles' | 'requests' | 'uses_table' | 'tests';

export const LINK_WEIGHTS: Record<LinkKind, number> = {
	calls: 0.8,
	handles: 0.8,
	requests: 0.7,
	extends: 0.6,
	uses_table: 0.6,
	imports: 0.5,
	tests: 0.5,
};

export interface GraphNode {
	path: string;
	symbol?: string;
	line?: number;
}

export interface Link {
	kind: LinkKind;
	to: GraphNode;
	/** True when the link points back at the node it was found from. */
	incoming?: boolean;
}

export interface Neighbour extends GraphNode {
	score: number;
	kind: LinkKind;
	via: string;
}

export const MAX_HOPS = 2;
export const MAX_NEIGHBOURS = 6;

const keyOf = (node: GraphNode) => `${node.path}\0${node.symbol ?? ''}`;

/** Links between code in different files, loaded only for the files near the task. */
export class MemoryGraph {
	private readonly source: IndexSource;
	private readonly store: MemoryStore | undefined;
	readonly links: ByteCache<Link[]>;
	private catalog: PathCatalog | undefined;
	private endpoints: ReturnType<IndexSource['endpoints']> | undefined;
	private tables: ReturnType<IndexSource['tables']> | undefined;

	private readonly syncCatalog: (() => void) | undefined;

	constructor(source: IndexSource, limitBytes: number, store?: MemoryStore, syncCatalog?: () => void) {
		this.syncCatalog = syncCatalog;
		this.source = source;
		this.store = store;
		this.links = new ByteCache(limitBytes);
		// Links saved in an earlier run only hold while the index is the same.
		stored(store, db => {
			const revision = source.revision?.();
			if (!revision || db.meta('links') !== revision) {
				db.dropLinks();
			}
		}, undefined);
	}

	/** Records that the saved links match the index. */
	save(): void {
		stored(this.store, db => {
			const revision = this.source.revision?.();
			if (revision) {
				db.setMeta('links', revision);
			}
		}, undefined);
	}

	invalidate(path?: string): void {
		stored(this.store, db => db.dropLinks(path), undefined);
		if (!path) {
			this.links.clear();
		} else {
			for (const key of this.links.keys()) {
				if (key.startsWith(`${path}\0`) || this.links.peek(key)?.some(link => link.to.path === path)) {
					this.links.delete(key);
				}
			}
		}
		this.catalog = undefined;
		this.endpoints = undefined;
		this.tables = undefined;
	}

	linksOf(node: GraphNode): Link[] {
		const key = keyOf(node);
		const cached = this.links.get(key);
		if (cached) {
			return cached;
		}
		const saved = stored(this.store, db => db.links(node.path, node.symbol ?? ''), undefined);
		if (saved) {
			this.links.set(key, saved, 64 + saved.length * 160);
			return saved;
		}
		const out: Link[] = [];
		const seen = new Set<string>([key]);
		const add = (kind: LinkKind, to: GraphNode, incoming = false) => {
			const id = keyOf(to);
			if (!to.path || seen.has(id)) {
				return;
			}
			seen.add(id);
			out.push({ kind, to, incoming });
		};
		const source = this.source;
		const definition = node.symbol ? source.definitions(node.symbol, node.path).find(item => item.path === node.path) : undefined;
		if (node.symbol && (!definition || isNotable(definition.kind, definition.startLine, definition.endLine))) {
			for (const hit of source.callees(node.symbol, node.path, 8)) {
				add('calls', { path: hit.path, symbol: hit.name, line: hit.line });
			}
			for (const hit of source.callers(node.symbol, node.path, 8)) {
				add('calls', { path: hit.path, symbol: hit.name === '(top level)' ? undefined : hit.name, line: hit.line }, true);
			}
			if (definition?.signature) {
				const heritage = parseHeritage(definition.signature, definition.name);
				for (const base of [...heritage.extends, ...heritage.implements].slice(0, 3)) {
					const target = source.definitions(base, node.path)[0];
					if (target) {
						add('extends', { path: target.path, symbol: target.name, line: target.startLine });
					}
				}
			}
		}
		this.endpoints ??= source.endpoints();
		for (const endpoint of this.endpoints) {
			const handled = endpoint.path === node.path && (!node.symbol || endpoint.handler === node.symbol);
			if (handled) {
				for (const caller of source.apiCallers(endpoint.route, endpoint.method).slice(0, 3)) {
					add('requests', { path: caller.path, line: caller.line }, true);
				}
			} else if (node.symbol && endpoint.handler === node.symbol) {
				add('handles', { path: endpoint.path, line: endpoint.line }, true);
			}
		}
		this.tables ??= source.tables();
		const body = node.symbol && this.tables.length > 0 ? (source.symbolText?.(node.path, node.symbol) ?? '').toLowerCase() : '';
		for (const table of this.tables) {
			if (table.path === node.path && (!node.symbol || node.symbol.toLowerCase() === table.table.toLowerCase())) {
				for (const user of source.tableUsers(table.table, 6)) {
					if (user.path !== node.path) {
						add('uses_table', { path: user.path, line: user.line }, true);
					}
				}
			} else if (node.symbol && table.table.length > 3 && (node.symbol.toLowerCase().includes(table.table.toLowerCase().replace(/s$/, '')) || new RegExp(`\\b${table.table.toLowerCase().replace(/\W/g, '')}\\b`).test(body))) {
				add('uses_table', { path: table.path, symbol: table.table });
			}
		}
		for (const target of source.imports(node.path).slice(0, 12)) {
			add('imports', { path: target });
		}
		for (const from of source.importers(node.path, 8)) {
			add('imports', { path: from }, true);
		}
		stored(this.store, () => this.syncCatalog?.(), undefined);
		const catalog = this.store?.open && this.store.catalog.has(node.path) ? this.store.catalog : (this.catalog ??= buildPathCatalog(source.paths()));
		for (const candidate of conventionCandidates(node.path, catalog, 4)) {
			if (candidate.kind === 'test' || candidate.kind === 'source') {
				add('tests', { path: candidate.path }, candidate.kind === 'test');
			}
		}
		const kept = out.slice(0, 40);
		this.links.set(key, kept, 64 + kept.length * 160);
		stored(this.store, db => db.putLinks(node.path, node.symbol ?? '', kept), undefined);
		return kept;
	}

	/** Spreads relevance from the seeds over at most two hops and returns the strongest neighbours. */
	spread(seeds: ReadonlyArray<GraphNode & { score: number }>, limit = MAX_NEIGHBOURS): Neighbour[] {
		const start = new Set(seeds.map(keyOf));
		const reached = new Map<string, Neighbour>();
		let frontier: Array<GraphNode & { score: number }> = [...seeds];
		for (let hop = 0; hop < MAX_HOPS && frontier.length > 0; hop++) {
			const next: Array<GraphNode & { score: number }> = [];
			for (const node of frontier) {
				const links = this.linksOf(node);
				// A hub passes on less to each of its many links.
				const hubs = this.source.importerCount(node.path);
				const damping = 1 / Math.sqrt(Math.max(1, (links.length + hubs) / 8));
				for (const link of links) {
					const key = keyOf(link.to);
					if (start.has(key)) {
						continue;
					}
					const score = node.score * LINK_WEIGHTS[link.kind] * damping * (link.incoming ? 0.8 : 1);
					const known = reached.get(key);
					if (known) {
						known.score += score * 0.5;
						continue;
					}
					const neighbour: Neighbour = { ...link.to, score, kind: link.kind, via: node.symbol ?? node.path };
					reached.set(key, neighbour);
					next.push(neighbour);
				}
			}
			frontier = next.sort((a, b) => b.score - a.score).slice(0, limit);
		}
		return [...reached.values()].sort((a, b) => b.score - a.score).slice(0, limit);
	}
}
