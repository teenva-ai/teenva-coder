/** Shared Teenva code-index schema. Keep in sync with teenva-web `code_index.py`. */

export const CODE_INDEX_SCHEMA_VERSION = '4';
export const CODE_INDEX_EMBEDDER = 'teenva-hash-v1';
export const CODE_INDEX_NEURAL_EMBEDDER = 'qwen3-embedding:4b';
export const CODE_INDEX_DB_NAME = 'code.sqlite';
export const CODE_INDEX_DIR = 'index';

export const CODE_INDEX_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY NOT NULL,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
	path TEXT PRIMARY KEY NOT NULL,
	content_hash TEXT NOT NULL,
	mtime_ms INTEGER NOT NULL DEFAULT 0,
	language TEXT NOT NULL DEFAULT '',
	size INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS symbols (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	start_line INTEGER NOT NULL,
	end_line INTEGER NOT NULL,
	parent TEXT NOT NULL DEFAULT '',
	signature TEXT NOT NULL DEFAULT '',
	doc TEXT NOT NULL DEFAULT '',
	exported INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS symbols_path ON symbols(path);
CREATE INDEX IF NOT EXISTS symbols_kind ON symbols(kind);

CREATE TABLE IF NOT EXISTS chunks (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	symbol TEXT NOT NULL,
	start_line INTEGER NOT NULL,
	text TEXT NOT NULL,
	hash_vec TEXT
);
CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
	text,
	symbol,
	path,
	tokenize = 'porter'
);

CREATE TABLE IF NOT EXISTS imports (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	imported TEXT NOT NULL,
	resolved TEXT NOT NULL DEFAULT '',
	kind TEXT NOT NULL DEFAULT 'import',
	start_line INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS imports_path ON imports(path);
CREATE INDEX IF NOT EXISTS imports_resolved ON imports(resolved);
CREATE INDEX IF NOT EXISTS imports_imported ON imports(imported);

CREATE TABLE IF NOT EXISTS refs (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL DEFAULT 'ref',
	start_line INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS refs_name ON refs(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS refs_path ON refs(path);

CREATE TABLE IF NOT EXISTS packages (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	name TEXT NOT NULL,
	version TEXT NOT NULL DEFAULT '',
	kind TEXT NOT NULL DEFAULT 'runtime',
	ecosystem TEXT NOT NULL DEFAULT 'other'
);
CREATE INDEX IF NOT EXISTS packages_name ON packages(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS packages_path ON packages(path);

CREATE TABLE IF NOT EXISTS endpoints (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	method TEXT NOT NULL,
	route TEXT NOT NULL,
	handler TEXT NOT NULL DEFAULT '',
	handler_line INTEGER NOT NULL DEFAULT 0,
	request_model TEXT NOT NULL DEFAULT '',
	response_model TEXT NOT NULL DEFAULT '',
	start_line INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS endpoints_route ON endpoints(route COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS endpoints_path ON endpoints(path);

CREATE TABLE IF NOT EXISTS db_columns (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL,
	table_name TEXT NOT NULL,
	column_name TEXT NOT NULL,
	col_type TEXT NOT NULL DEFAULT '',
	nullable INTEGER NOT NULL DEFAULT 1,
	primary_key INTEGER NOT NULL DEFAULT 0,
	ref_table TEXT NOT NULL DEFAULT '',
	ref_column TEXT NOT NULL DEFAULT '',
	start_line INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS db_columns_table ON db_columns(table_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS db_columns_path ON db_columns(path);
`;

/** Columns added to `symbols` after schema 3. Existing databases get them with ALTER TABLE. */
export const CODE_INDEX_SYMBOL_COLUMNS: ReadonlyArray<readonly [string, string]> = [
	['parent', "TEXT NOT NULL DEFAULT ''"],
	['signature', "TEXT NOT NULL DEFAULT ''"],
	['doc', "TEXT NOT NULL DEFAULT ''"],
	['exported', 'INTEGER NOT NULL DEFAULT 0'],
];

/** The statements needed to bring a schema 3 `symbols` table up to schema 4, given its current column names. */
export function symbolMigrationStatements(existingColumns: Iterable<string>): string[] {
	const have = new Set(existingColumns);
	return CODE_INDEX_SYMBOL_COLUMNS
		.filter(([name]) => !have.has(name))
		.map(([name, type]) => `ALTER TABLE symbols ADD COLUMN ${name} ${type}`);
}

