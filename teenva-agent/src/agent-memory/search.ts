import { languageOf } from '../code-index/extract.ts';
import type { CodeIndexHit } from '../code-index/store.ts';
import type { IndexedSymbol, IndexSource } from './index-source.ts';
import { LARGE_WORKSPACE_FILES } from './limits.ts';
import { stored, type MemoryStore } from './store.ts';
import { identifiers, queryTerms, splitWords, stem } from './text.ts';

const SYNONYMS: readonly string[][] = [
	['auth', 'login', 'signin', 'session', 'credential'],
	['user', 'account', 'member', 'customer'],
	['config', 'setting', 'option', 'preference'],
	['delete', 'remove', 'drop', 'destroy'],
	['create', 'new', 'insert', 'add'],
	['update', 'edit', 'modify', 'change'],
	['fetch', 'load', 'retrieve', 'query'],
	['error', 'fail', 'exception', 'fault'],
	['price', 'cost', 'amount', 'fee'],
	['pay', 'payment', 'charge', 'billing'],
	['mail', 'email', 'notification', 'notify'],
	['route', 'endpoint', 'api'],
	['db', 'database', 'table', 'schema'],
	['test', 'spec', 'check'],
	['cache', 'store', 'memo'],
	['list', 'listing', 'overview'],
	['ship', 'shipment', 'delivery', 'dispatch'],
	['stock', 'inventory', 'warehouse'],
];

const SYNONYM_MAP = new Map<string, string[]>();
for (const group of SYNONYMS) {
	const stems = group.map(stem);
	for (const word of stems) {
		SYNONYM_MAP.set(word, stems.filter(other => other !== word));
	}
}

export interface SearchFilter {
	folder?: string;
	/** Extension such as `.ts` or a language name. */
	fileType?: string;
	kind?: string;
}

export interface SearchOptions {
	limit?: number;
	filter?: SearchFilter;
	/** Files the current task uses. */
	taskPaths?: readonly string[];
}

export interface SearchHit {
	path: string;
	symbol: string;
	startLine: number;
	endLine?: number;
	score: number;
	reason?: string;
}

function trigrams(word: string): string[] {
	const padded = ` ${word.toLowerCase()} `;
	const out: string[] = [];
	for (let index = 0; index < padded.length - 2; index++) {
		out.push(padded.slice(index, index + 3));
	}
	return out;
}

function editDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) {
		return max + 1;
	}
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		let low = i;
		for (let j = 1; j <= b.length; j++) {
			row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			low = Math.min(low, row[j]);
		}
		if (low > max) {
			return max + 1;
		}
		previous = row;
	}
	return previous[b.length];
}

const MAX_SYMBOLS = 40_000;
const SYNC_BATCH = 100;

const wordsOf = (name: string) => [...new Set(splitWords(name).map(stem))].filter(word => word.length >= 3);
const baseName = (file: string) => (file.split('/').at(-1) ?? file).replace(/\.[^.]+$/, '');

/**
 * Elasticsearch-style search over the code index: the index's own BM25 and fused lanes, plus split identifiers,
 * typo tolerance, synonyms, filters and a boost for the files of the current task.
 */
export class MemorySearch {
	private readonly source: IndexSource;
	private readonly store: MemoryStore | undefined;
	private synced = false;
	private generation = 0;
	private readonly dirty = new Set<string>();
	private byWord: Map<string, IndexedSymbol[]> | undefined;
	private byTrigram = new Map<string, Set<string>>();
	private vocabulary = new Map<string, string>();
	private learned = new Map<string, Set<string>>();

	constructor(source: IndexSource, store?: MemoryStore) {
		this.source = source;
		this.store = source.fileHashes && source.symbolsOf ? store : undefined;
	}

	private get db(): MemoryStore | undefined {
		return this.store?.open ? this.store : undefined;
	}

	invalidate(path?: string): void {
		if (path) {
			this.dirty.add(path);
		} else {
			this.synced = false;
			this.generation++;
		}
		this.byWord = undefined;
		this.byTrigram.clear();
		this.vocabulary.clear();
		this.learned.clear();
	}

	get bytes(): number {
		return (this.byWord?.size ?? 0) * 200 + this.byTrigram.size * 120;
	}

	/** Brings the stored index up to date, a batch at a time. */
	async prepare(): Promise<void> {
		const db = this.db;
		if (!db || this.synced) {
			return;
		}
		const generation = this.generation;
		const todo = this.pending(db);
		for (let index = 0; index < todo.length && db.open && !this.synced; index += SYNC_BATCH) {
			this.syncFiles(db, todo.slice(index, index + SYNC_BATCH));
			await new Promise(resolve => setImmediate(resolve));
		}
		if (db.open && !this.synced && generation === this.generation) {
			this.finishSync(db);
		}
	}

	private pending(db: MemoryStore): string[] {
		const known = db.fileHashes();
		const todo: string[] = [];
		for (const { path, hash } of this.source.fileHashes!()) {
			if (known.get(path) !== hash) {
				todo.push(path);
			}
			known.delete(path);
		}
		if (known.size > 0) {
			db.transaction(() => known.forEach((_, path) => db.dropFile(path)));
		}
		return todo;
	}

	private syncFiles(db: MemoryStore, files: readonly string[]): void {
		db.transaction(() => {
			for (const file of files) {
				const hash = this.source.contentHash(file);
				if (hash === undefined) {
					db.dropFile(file);
					continue;
				}
				const symbols = this.source.symbolsOf!(file).map(symbol => ({ ...symbol, words: wordsOf(symbol.name) }));
				db.putFile(file, hash, symbols);
				for (const name of [baseName(file), ...symbols.map(symbol => symbol.name)]) {
					if (name.length >= 5) {
						db.addName(name);
					}
				}
			}
		});
	}

	private finishSync(db: MemoryStore): void {
		const revision = this.source.revision?.() ?? '';
		if (!revision || db.meta('synonyms') !== revision) {
			db.setSynonyms(this.learnedPairs());
			db.setMeta('synonyms', revision);
		}
		this.synced = true;
	}

	/** Makes sure the stored index is current. */
	sync(): void {
		this.ready();
	}

	private ready(): MemoryStore | undefined {
		const db = this.db;
		if (!db) {
			return undefined;
		}
		if (!this.synced) {
			const todo = this.pending(db);
			for (let index = 0; index < todo.length; index += SYNC_BATCH) {
				this.syncFiles(db, todo.slice(index, index + SYNC_BATCH));
			}
			this.finishSync(db);
		}
		if (this.dirty.size > 0) {
			const files = [...this.dirty].filter(file => db.fileHash(file) !== this.source.contentHash(file));
			this.dirty.clear();
			if (files.length > 0) {
				this.syncFiles(db, files);
				this.finishSync(db);
			}
		}
		return db;
	}

	private learnedPairs(): Array<[string, string]> {
		const pairs: Array<[string, string]> = [];
		// A route and the handler behind it name the same thing in the project's own words.
		for (const endpoint of this.source.endpoints()) {
			const route = queryTerms(endpoint.route.replace(/[:{][^/}]+}?/g, ''), 4);
			const handler = queryTerms(endpoint.handler, 4);
			for (const a of route) {
				for (const b of handler) {
					if (a !== b) {
						pairs.push([a, b]);
					}
				}
			}
		}
		// A table and the module that defines it.
		for (const table of this.source.tables().slice(0, 200)) {
			const owner = queryTerms(baseName(table.path), 3);
			for (const a of queryTerms(table.table, 3)) {
				for (const b of owner) {
					if (a !== b && !/^(?:schema|model|migration|table|entity)$/.test(b)) {
						pairs.push([a, b]);
					}
				}
			}
		}
		return pairs;
	}

	private ensure(): Map<string, IndexedSymbol[]> {
		if (this.byWord) {
			return this.byWord;
		}
		const byWord = new Map<string, IndexedSymbol[]>();
		const cap = this.source.fileCount() > LARGE_WORKSPACE_FILES ? MAX_SYMBOLS / 4 : MAX_SYMBOLS;
		for (const symbol of this.source.symbols(cap)) {
			for (const word of new Set(splitWords(symbol.name).map(stem))) {
				if (word.length < 3) {
					continue;
				}
				const list = byWord.get(word);
				if (list) {
					if (list.length < 200) {
						list.push(symbol);
					}
				} else {
					byWord.set(word, [symbol]);
				}
			}
			this.learnName(symbol.name);
		}
		for (const file of this.source.paths().slice(0, cap)) {
			const base = file.split('/').at(-1) ?? file;
			this.learnName(base.replace(/\.[^.]+$/, ''));
		}
		for (const [a, b] of this.learnedPairs()) {
			this.link(a, b);
		}
		this.byWord = byWord;
		return byWord;
	}

	private link(a: string, b: string): void {
		for (const [from, to] of [[a, b], [b, a]]) {
			const set = this.learned.get(from) ?? new Set<string>();
			if (set.size < 4) {
				set.add(to);
			}
			this.learned.set(from, set);
		}
	}

	private learnName(name: string): void {
		const key = name.toLowerCase();
		if (key.length < 5 || this.vocabulary.has(key)) {
			return;
		}
		this.vocabulary.set(key, name);
		for (const gram of trigrams(key)) {
			const set = this.byTrigram.get(gram);
			if (set) {
				set.add(key);
			} else {
				this.byTrigram.set(gram, new Set([key]));
			}
		}
	}

	/** The closest known name for a misspelled one. */
	correct(word: string): string | undefined {
		const key = word.toLowerCase();
		const db = this.ready();
		if (db) {
			if (key.length < 5 || db.name(key) !== undefined) {
				return undefined;
			}
			const max = key.length > 8 ? 2 : 1;
			let best: { name: string; distance: number } | undefined;
			for (const name of db.similarNames(key)) {
				const distance = editDistance(key, name, max);
				if (distance <= max && (!best || distance < best.distance)) {
					best = { name, distance };
				}
			}
			return best ? db.name(best.name) : undefined;
		}
		this.ensure();
		if (key.length < 5 || this.vocabulary.has(key)) {
			return undefined;
		}
		const counts = new Map<string, number>();
		const grams = trigrams(key);
		for (const gram of grams) {
			for (const name of this.byTrigram.get(gram) ?? []) {
				counts.set(name, (counts.get(name) ?? 0) + 1);
			}
		}
		const max = key.length > 8 ? 2 : 1;
		let best: { name: string; distance: number } | undefined;
		for (const [name, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
			if (count < grams.length / 2) {
				break;
			}
			const distance = editDistance(key, name, max);
			if (distance <= max && (!best || distance < best.distance)) {
				best = { name, distance };
			}
		}
		return best ? this.vocabulary.get(best.name) : undefined;
	}

	/** The query's words with their synonyms. */
	expand(text: string): { terms: string[]; related: string[] } {
		const db = this.ready();
		if (!db) {
			this.ensure();
		}
		const terms = queryTerms(text);
		const related = new Set<string>();
		for (const term of terms) {
			const learned = db ? stored(db, store => store.synonyms(term), []) : this.learned.get(term) ?? [];
			for (const other of [...(SYNONYM_MAP.get(term) ?? []), ...learned]) {
				if (!terms.includes(other)) {
					related.add(other);
				}
			}
		}
		return { terms, related: [...related].slice(0, 12) };
	}

	search(text: string, options: SearchOptions = {}): SearchHit[] {
		const query = text.trim().slice(0, 1200);
		if (!query) {
			return [];
		}
		const limit = options.limit ?? 12;
		const taskPaths = new Set(options.taskPaths ?? []);
		const hits = new Map<string, SearchHit>();
		const add = (hit: SearchHit) => {
			if (!this.passes(hit, options.filter)) {
				return;
			}
			const key = `${hit.path}\0${hit.symbol || hit.startLine}`;
			const known = hits.get(key);
			if (known) {
				known.score = Math.max(known.score, hit.score) + Math.min(known.score, hit.score) * 0.3;
				known.endLine ??= hit.endLine;
			} else {
				hits.set(key, { ...hit });
			}
		};

		const db = this.ready();
		const words = db ? undefined : this.ensure();
		const known = (word: string) => db ? db.hasWord(word) : words!.has(word);
		const unknown = (query.match(/\b[A-Za-z]{6,}\b/g) ?? []).filter(word => !known(stem(word.toLowerCase()))).slice(0, 6);
		const corrections = [...new Set([...identifiers(query), ...unknown])].map(name => this.correct(name)).filter((name): name is string => !!name);
		const asked = corrections.length > 0 ? `${query} ${corrections.join(' ')}` : query;
		const found: CodeIndexHit[] = this.source.query(asked, Math.max(limit * 2, 16), [...taskPaths]);
		found.forEach((hit, rank) => add({
			path: hit.path, symbol: hit.symbol, startLine: hit.startLine, endLine: hit.endLine,
			score: 1 / (1 + rank * 0.25) * (hit.lane === 'related' || hit.lane === 'graph' ? 0.6 : 1), reason: hit.reason,
		}));

		const { terms, related } = this.expand(asked);
		const scored = new Map<string, [IndexedSymbol, number]>();
		const weigh = (word: string, weight: number) => {
			const list = db ? db.symbolsWith(word) : words!.get(word) ?? [];
			const rarity = 1 / Math.log2(2 + list.length);
			for (const symbol of list) {
				const key = `${symbol.path}\0${symbol.name}\0${symbol.startLine}`;
				const entry = scored.get(key);
				if (entry) {
					entry[1] += weight * rarity;
				} else {
					scored.set(key, [symbol, weight * rarity]);
				}
			}
		};
		terms.forEach(term => weigh(term, 1));
		related.forEach(term => weigh(term, 0.4));
		const best = [...scored.values()].sort((a, b) => b[1] - a[1]).slice(0, limit);
		const top = best[0]?.[1] ?? 1;
		for (const [symbol, score] of best) {
			add({ path: symbol.path, symbol: symbol.name, startLine: symbol.startLine, endLine: symbol.endLine > symbol.startLine ? symbol.endLine : undefined, score: 0.8 * score / top });
		}
		// Identifiers used inside other functions: the functions that mention the best names.
		for (const [symbol] of best.slice(0, 2)) {
			for (const mention of this.source.mentions(symbol.name, 4)) {
				add({ path: mention.path, symbol: '', startLine: mention.line, score: 0.25, reason: `uses ${symbol.name}` });
			}
		}

		return [...hits.values()]
			.map(hit => taskPaths.has(hit.path) ? { ...hit, score: hit.score * 1.5 } : hit)
			.sort((a, b) => b.score - a.score)
			.slice(0, limit);
	}

	private passes(hit: SearchHit, filter: SearchFilter | undefined): boolean {
		if (!filter) {
			return true;
		}
		if (filter.folder && !hit.path.startsWith(filter.folder.replace(/\/?$/, '/'))) {
			return false;
		}
		if (filter.fileType) {
			const type = filter.fileType.toLowerCase();
			if (!hit.path.toLowerCase().endsWith(type.startsWith('.') ? type : `.${type}`) && languageOf(hit.path) !== type) {
				return false;
			}
		}
		if (filter.kind) {
			const symbol = hit.symbol ? this.source.definitions(hit.symbol, hit.path).find(item => item.path === hit.path) : undefined;
			if (!symbol || !symbol.kind.toLowerCase().includes(filter.kind.toLowerCase())) {
				return false;
			}
		}
		return true;
	}
}
