/** Shared Teenva code-index schema. Keep in sync with teenva-web `code_index.py`. */

export const CODE_INDEX_SCHEMA_VERSION = '3';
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
	end_line INTEGER NOT NULL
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
`;
