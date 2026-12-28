import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { PathCatalog } from '../code-index/expand.ts';
import { CODE_INDEX_DIR } from '../code-index/schema.ts';
import type { Link } from './graph.ts';
import type { IndexedSymbol } from './index-source.ts';

export const MEMORY_DB_NAME = 'memory.sqlite';
const VERSION = '1';
const MB = 1024 * 1024;
export const DISK_LIMIT = 256 * MB;
const TASK_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

const DDL = `
PRAGMA busy_timeout = 2000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA cache_size = -2048;
PRAGMA temp_store = FILE;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, dir TEXT NOT NULL, base TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS files_dir ON files(dir);
CREATE INDEX IF NOT EXISTS files_base ON files(base);

CREATE TABLE IF NOT EXISTS symbols (id INTEGER PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS symbols_path ON symbols(path);
CREATE TABLE IF NOT EXISTS words (word TEXT NOT NULL, symbol INTEGER NOT NULL, PRIMARY KEY (word, symbol)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS words_symbol ON words(symbol);

CREATE TABLE IF NOT EXISTS names (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS names_fts USING fts5(key, content='names', content_rowid='id', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS names_insert AFTER INSERT ON names BEGIN
	INSERT INTO names_fts(rowid, key) VALUES (new.id, new.key);
END;
CREATE TRIGGER IF NOT EXISTS names_delete AFTER DELETE ON names BEGIN
	INSERT INTO names_fts(names_fts, rowid, key) VALUES ('delete', old.id, old.key);
END;

CREATE TABLE IF NOT EXISTS synonyms (word TEXT NOT NULL, other TEXT NOT NULL, PRIMARY KEY (word, other)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS nodes (id INTEGER PRIMARY KEY, path TEXT NOT NULL, symbol TEXT NOT NULL, used INTEGER NOT NULL, UNIQUE (path, symbol));
CREATE TABLE IF NOT EXISTS links (node INTEGER NOT NULL, ord INTEGER NOT NULL, kind TEXT NOT NULL, to_path TEXT NOT NULL, to_symbol TEXT, to_line INTEGER, incoming INTEGER NOT NULL, PRIMARY KEY (node, ord)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS links_to ON links(to_path);

CREATE TABLE IF NOT EXISTS structures (path TEXT PRIMARY KEY, hash TEXT NOT NULL, data BLOB NOT NULL, used INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS structures_used ON structures(used);

CREATE TABLE IF NOT EXISTS tasks (session TEXT PRIMARY KEY, data TEXT NOT NULL, used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots (session TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, data BLOB NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (session, path));
CREATE TABLE IF NOT EXISTS outputs (turn TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, data BLOB NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (turn, kind, id));
`;

type Param = string | number | null | Uint8Array;

const pack = (text: string): Uint8Array => deflateRawSync(Buffer.from(text, 'utf8'), { level: 1 });
const unpack = (data: Uint8Array): string => inflateRawSync(data).toString('utf8');

interface SymbolRow { id: number; path: string; name: string; kind: string; start_line: number; end_line: number }

/** The agent memory's own database, next to the code index. */
export class MemoryStore {
	readonly file: string;
	private readonly db: DatabaseSync;
	private readonly statements = new Map<string, StatementSync>();
	private closed = false;
	private writes = 0;

	private constructor(file: string) {
		this.file = file;
		this.db = new DatabaseSync(file);
		try {
			this.db.exec(DDL);
			const version = this.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'version'`)?.value;
			if (version !== undefined && version !== VERSION) {
				throw new Error('outdated memory database');
			}
			this.setMeta('version', VERSION);
		} catch (err) {
			this.db.close();
			throw err;
		}
	}

	/** Opens the database of a workspace. Undefined when it cannot be used. */
	static open(root: string): MemoryStore | undefined {
		const file = path.join(root, '.teenva', CODE_INDEX_DIR, MEMORY_DB_NAME);
		try {
			mkdirSync(path.dirname(file), { recursive: true });
			let store: MemoryStore;
			try {
				store = new MemoryStore(file);
			} catch (err) {
				if (!/outdated|malformed|not a database|corrupt/i.test(String(err))) {
					throw err;
				}
				for (const suffix of ['', '-wal', '-shm']) {
					rmSync(file + suffix, { force: true });
				}
				store = new MemoryStore(file);
			}
			store.prune();
			return store;
		} catch {
			return undefined;
		}
	}

	get open(): boolean {
		return !this.closed;
	}

	close(): void {
		if (!this.closed) {
			this.closed = true;
			this.statements.clear();
			this.db.close();
		}
	}

	private sql(text: string): StatementSync {
		let statement = this.statements.get(text);
		if (!statement) {
			statement = this.db.prepare(text);
			this.statements.set(text, statement);
		}
		return statement;
	}

	private all<T>(text: string, ...params: Param[]): T[] {
		return this.sql(text).all(...params) as T[];
	}

	private get<T>(text: string, ...params: Param[]): T | undefined {
		return this.sql(text).get(...params) as T | undefined;
	}

	private run(text: string, ...params: Param[]): void {
		this.sql(text).run(...params);
	}

	transaction(work: () => void): void {
		this.db.exec('BEGIN');
		try {
			work();
			this.db.exec('COMMIT');
		} catch (err) {
			this.db.exec('ROLLBACK');
			throw err;
		}
	}

	meta(key: string): string | undefined {
		return this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value;
	}

	setMeta(key: string, value: string): void {
		this.run('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', key, value);
	}

	// Files and the search index

	fileHashes(): Map<string, string> {
		return new Map(this.all<{ path: string; hash: string }>('SELECT path, hash FROM files').map(row => [row.path, row.hash]));
	}

	fileHash(file: string): string | undefined {
		return this.get<{ hash: string }>('SELECT hash FROM files WHERE path = ?', file)?.hash;
	}

	dropFile(file: string): void {
		this.run('DELETE FROM words WHERE symbol IN (SELECT id FROM symbols WHERE path = ?)', file);
		this.run('DELETE FROM symbols WHERE path = ?', file);
		this.run('DELETE FROM files WHERE path = ?', file);
	}

	putFile(file: string, hash: string, symbols: ReadonlyArray<IndexedSymbol & { words: readonly string[] }>): void {
		this.dropFile(file);
		const slash = file.lastIndexOf('/');
		this.run('INSERT INTO files(path, dir, base, hash) VALUES (?, ?, ?, ?)', file, slash < 0 ? '' : file.slice(0, slash), file.slice(slash + 1), hash);
		for (const symbol of symbols) {
			const id = Number(this.sql('INSERT INTO symbols(path, name, kind, start_line, end_line) VALUES (?, ?, ?, ?, ?)').run(file, symbol.name, symbol.kind, symbol.startLine, symbol.endLine).lastInsertRowid);
			for (const word of symbol.words) {
				this.run('INSERT OR IGNORE INTO words(word, symbol) VALUES (?, ?)', word, id);
			}
		}
	}

	readonly catalog: PathCatalog = {
		has: file => this.get('SELECT 1 AS x FROM files WHERE path = ?', file) !== undefined,
		byBasename: name => this.all<{ path: string }>('SELECT path FROM files WHERE base = ? LIMIT 200', name).map(row => row.path),
		inDir: dir => this.all<{ path: string }>('SELECT path FROM files WHERE dir = ? LIMIT 500', dir).map(row => row.path),
	};

	hasWord(word: string): boolean {
		return this.get('SELECT 1 AS x FROM words WHERE word = ? LIMIT 1', word) !== undefined;
	}

	symbolsWith(word: string, limit = 200): Array<IndexedSymbol & { id: number }> {
		return this.all<SymbolRow>('SELECT s.id, s.path, s.name, s.kind, s.start_line, s.end_line FROM words w JOIN symbols s ON s.id = w.symbol WHERE w.word = ? LIMIT ?', word, limit)
			.map(row => ({ id: row.id, path: row.path, name: row.name, kind: row.kind, startLine: row.start_line, endLine: row.end_line, signature: '' }));
	}

	addName(name: string): void {
		this.run('INSERT OR IGNORE INTO names(key, name) VALUES (?, ?)', name.toLowerCase(), name);
	}

	name(key: string): string | undefined {
		return this.get<{ name: string }>('SELECT name FROM names WHERE key = ?', key)?.name;
	}

	/** Known names that share the most trigrams with `key`. */
	similarNames(key: string, limit = 20): string[] {
		const grams = new Set<string>();
		for (let index = 0; index + 3 <= key.length; index++) {
			grams.add(`"${key.slice(index, index + 3).replace(/"/g, '""')}"`);
		}
		if (grams.size === 0) {
			return [];
		}
		return this.all<{ key: string }>('SELECT key FROM names_fts WHERE names_fts MATCH ? ORDER BY rank LIMIT ?', [...grams].slice(0, 24).join(' OR '), limit).map(row => row.key);
	}

	setSynonyms(pairs: Iterable<readonly [string, string]>): void {
		this.transaction(() => {
			this.run('DELETE FROM synonyms');
			for (const [a, b] of pairs) {
				this.run('INSERT OR IGNORE INTO synonyms(word, other) VALUES (?, ?)', a, b);
				this.run('INSERT OR IGNORE INTO synonyms(word, other) VALUES (?, ?)', b, a);
			}
		});
	}

	synonyms(word: string): string[] {
		return this.all<{ other: string }>('SELECT other FROM synonyms WHERE word = ? LIMIT 4', word).map(row => row.other);
	}

	// Graph

	links(file: string, symbol: string): Link[] | undefined {
		const node = this.get<{ id: number }>('SELECT id FROM nodes WHERE path = ? AND symbol = ?', file, symbol);
		if (!node) {
			return undefined;
		}
		return this.all<{ kind: Link['kind']; to_path: string; to_symbol: string | null; to_line: number | null; incoming: number }>('SELECT kind, to_path, to_symbol, to_line, incoming FROM links WHERE node = ? ORDER BY ord', node.id)
			.map(row => ({
				kind: row.kind,
				to: { path: row.to_path, ...(row.to_symbol !== null ? { symbol: row.to_symbol } : {}), ...(row.to_line !== null ? { line: row.to_line } : {}) },
				incoming: row.incoming === 1,
			}));
	}

	putLinks(file: string, symbol: string, links: readonly Link[]): void {
		this.transaction(() => {
			this.dropNode(file, symbol);
			const id = Number(this.sql('INSERT INTO nodes(path, symbol, used) VALUES (?, ?, ?)').run(file, symbol, Date.now()).lastInsertRowid);
			links.forEach((link, ord) => this.run('INSERT INTO links(node, ord, kind, to_path, to_symbol, to_line, incoming) VALUES (?, ?, ?, ?, ?, ?, ?)',
				id, ord, link.kind, link.to.path, link.to.symbol ?? null, link.to.line ?? null, link.incoming ? 1 : 0));
		});
	}

	private dropNode(file: string, symbol: string): void {
		this.run('DELETE FROM links WHERE node IN (SELECT id FROM nodes WHERE path = ? AND symbol = ?)', file, symbol);
		this.run('DELETE FROM nodes WHERE path = ? AND symbol = ?', file, symbol);
	}

	/** Forgets the links from and to a file, or all links. */
	dropLinks(file?: string): void {
		if (file === undefined) {
			this.db.exec('DELETE FROM links; DELETE FROM nodes;');
			return;
		}
		const ids = this.all<{ id: number }>('SELECT id FROM nodes WHERE path = ? UNION SELECT node FROM links WHERE to_path = ?', file, file);
		for (const { id } of ids) {
			this.run('DELETE FROM links WHERE node = ?', id);
			this.run('DELETE FROM nodes WHERE id = ?', id);
		}
	}

	// Parsed structures

	structure<T>(file: string, hash: string): T | undefined {
		const row = this.get<{ data: Uint8Array }>('SELECT data FROM structures WHERE path = ? AND hash = ?', file, hash);
		return row ? JSON.parse(unpack(row.data)) as T : undefined;
	}

	putStructure(file: string, hash: string, value: unknown): void {
		this.run('INSERT OR REPLACE INTO structures(path, hash, data, used) VALUES (?, ?, ?, ?)', file, hash, pack(JSON.stringify(value)), Date.now());
		this.wrote();
	}

	dropStructure(file: string): void {
		this.run('DELETE FROM structures WHERE path = ?', file);
	}

	// Tasks

	task<T>(session: string): T | undefined {
		const row = this.get<{ data: string }>('SELECT data FROM tasks WHERE session = ?', session);
		return row ? JSON.parse(row.data) as T : undefined;
	}

	putTask(session: string, value: unknown): void {
		this.run('INSERT OR REPLACE INTO tasks(session, data, used) VALUES (?, ?, ?)', session, JSON.stringify(value), Date.now());
	}

	snapshot(session: string, file: string): { hash: string; lines: string[] } | undefined {
		const row = this.get<{ hash: string; data: Uint8Array }>('SELECT hash, data FROM snapshots WHERE session = ? AND path = ?', session, file);
		return row ? { hash: row.hash, lines: unpack(row.data).split('\n') } : undefined;
	}

	putSnapshot(session: string, file: string, hash: string, lines: readonly string[]): void {
		if (this.get<{ hash: string }>('SELECT hash FROM snapshots WHERE session = ? AND path = ?', session, file)?.hash === hash) {
			return;
		}
		this.run('INSERT OR REPLACE INTO snapshots(session, path, hash, data, used) VALUES (?, ?, ?, ?, ?)', session, file, hash, pack(lines.join('\n')), Date.now());
		this.run('DELETE FROM snapshots WHERE session = ? AND path NOT IN (SELECT path FROM snapshots WHERE session = ? ORDER BY used DESC, rowid DESC LIMIT 60)', session, session);
		this.wrote();
	}

	// Tool output of one turn

	output(turn: string, kind: string, id: string): string | undefined {
		const row = this.get<{ data: Uint8Array }>('SELECT data FROM outputs WHERE turn = ? AND kind = ? AND id = ?', turn, kind, id);
		return row ? unpack(row.data) : undefined;
	}

	hasOutput(turn: string, kind: string, id: string): boolean {
		return this.get('SELECT 1 AS x FROM outputs WHERE turn = ? AND kind = ? AND id = ?', turn, kind, id) !== undefined;
	}

	putOutput(turn: string, kind: string, id: string, text: string): void {
		this.run('INSERT OR REPLACE INTO outputs(turn, kind, id, data, used) VALUES (?, ?, ?, ?, ?)', turn, kind, id, pack(text), Date.now());
	}

	dropOutputs(turn: string): void {
		this.run('DELETE FROM outputs WHERE turn = ?', turn);
	}

	// Upkeep

	private wrote(): void {
		if (++this.writes % 200 === 0) {
			this.prune();
		}
	}

	get diskBytes(): number {
		const pages = this.get<{ page_count: number }>('PRAGMA page_count')?.page_count ?? 0;
		const free = this.get<{ freelist_count: number }>('PRAGMA freelist_count')?.freelist_count ?? 0;
		const size = this.get<{ page_size: number }>('PRAGMA page_size')?.page_size ?? 4096;
		return (pages - free) * size;
	}

	prune(limit = DISK_LIMIT): void {
		const now = Date.now();
		this.run('DELETE FROM outputs WHERE used < ?', now - DAY);
		this.run('DELETE FROM tasks WHERE used < ?', now - TASK_DAYS * DAY);
		this.run('DELETE FROM snapshots WHERE used < ?', now - 7 * DAY);
		for (let round = 0; round < 8 && this.diskBytes > limit; round++) {
			for (const table of ['snapshots', 'structures', 'nodes']) {
				const count = this.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)?.n ?? 0;
				if (count > 0) {
					this.run(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} ORDER BY used LIMIT ?)`, Math.ceil(count / 2));
				}
			}
			this.run('DELETE FROM links WHERE node NOT IN (SELECT id FROM nodes)');
		}
	}
}

/** Tool output of one turn in the database. Falls back to RAM when the database fails. */
export class TurnOutputs {
	private readonly store: MemoryStore;
	private readonly turn: string;
	private readonly kind: string;
	private readonly spare = new Map<string, string>();

	constructor(store: MemoryStore, turn: string, kind: string) {
		this.store = store;
		this.turn = turn;
		this.kind = kind;
	}

	get(id: string): string | undefined {
		return this.spare.get(id) ?? stored(this.store, db => db.output(this.turn, this.kind, id), undefined);
	}

	set(id: string, output: string): void {
		if (stored(this.store, db => { db.putOutput(this.turn, this.kind, id, output); return true; }, false)) {
			this.spare.delete(id);
		} else {
			this.spare.set(id, output);
		}
	}

	has(id: string): boolean {
		return this.spare.has(id) || stored(this.store, db => db.hasOutput(this.turn, this.kind, id), false);
	}

	drop(): void {
		this.spare.clear();
		stored(this.store, db => db.dropOutputs(this.turn), undefined);
	}
}

/** Runs a database step. A failure gives `fallback`, so the agent keeps working. */
export function stored<T>(store: MemoryStore | undefined, work: (store: MemoryStore) => T, fallback: T): T {
	if (!store?.open) {
		return fallback;
	}
	try {
		return work(store);
	} catch {
		return fallback;
	}
}
