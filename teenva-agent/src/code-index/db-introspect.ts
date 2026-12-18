/**
 * Reads the structure of a live Postgres or MySQL database: tables, views, columns, types, keys, foreign keys
 * and indexes. It never reads rows.
 *
 * This module has no driver dependency. The editor passes in a `DbDriver` that is already connected through a
 * read-only session. Every statement here is a fixed catalog query. Nothing from the user or the model is
 * spliced into SQL: schema names travel as parameters and table filters are applied in JavaScript afterwards.
 */

import type { SqliteTable } from './sqlite-introspect.ts';

export type DbEngine = 'postgres' | 'mysql';

/** One table or view. The shape is shared with SQLite so one formatter prints all of them. */
export interface DbTable extends SqliteTable {
	kind?: 'table' | 'view' | 'materialized view';
}

export interface DbDriver {
	query(sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
	close(): Promise<void>;
}

export interface DbStructure {
	engine: DbEngine;
	database: string;
	version: string;
	/** Tables after the name filter, capped at `maxTables`. */
	tables: DbTable[];
	/** Tables and views that matched, before the cap. */
	total: number;
	truncated: boolean;
}

export interface ParsedDbUrl {
	engine: DbEngine;
	host: string;
	port: number;
	database: string;
	user: string;
	/** The raw sslmode (Postgres) or ssl (MySQL) query value, lower-cased. */
	ssl: string;
}

export type DbTls = false | { rejectUnauthorized: boolean };

const SCHEMES: Record<string, DbEngine> = {
	'postgres:': 'postgres',
	'postgresql:': 'postgres',
	'mysql:': 'mysql',
	'mariadb:': 'mysql',
};
const DEFAULT_PORT: Record<DbEngine, number> = { postgres: 5432, mysql: 3306 };
const MAX_CATALOG_TABLES = 2000;
export const DEFAULT_MAX_TABLES = 80;

/**
 * Parses a connection URL that carries no password. A password in the URL is refused: settings files are read
 * by tools and often committed, so the password belongs in the editor's secret storage.
 */
export function parseDbUrl(raw: string): ParsedDbUrl {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new Error('The connection URL is not valid. Use postgresql://user@host:5432/database or mysql://user@host:3306/database.');
	}
	const engine = SCHEMES[url.protocol];
	if (!engine) {
		throw new Error(`Unsupported database scheme "${url.protocol.replace(':', '')}". Use postgresql, postgres, mysql or mariadb.`);
	}
	if (url.password) {
		throw new Error('Remove the password from the connection URL. Store it with "Teenva AI: Set Database Password" so it stays out of settings files.');
	}
	if (!url.hostname) {
		throw new Error('The connection URL has no host.');
	}
	const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
	if (!database) {
		throw new Error('The connection URL has no database name.');
	}
	const user = decodeURIComponent(url.username);
	if (!user) {
		throw new Error('The connection URL has no user. Use a read-only role.');
	}
	const port = url.port ? Number(url.port) : DEFAULT_PORT[engine];
	if (!Number.isInteger(port) || port < 1 || port > 65_535) {
		throw new Error('The connection URL has an invalid port.');
	}
	const ssl = (url.searchParams.get(engine === 'postgres' ? 'sslmode' : 'ssl') ?? '').toLowerCase();
	return { engine, host: url.hostname.replace(/^\[|\]$/g, ''), port, database, user, ssl };
}

export function isLoopbackHost(host: string): boolean {
	return host === 'localhost' || host === '::1' || host === '0.0.0.0' || /^127\./.test(host);
}

/**
 * Transport security for a connection. A remote host is encrypted unless the URL says `sslmode=disable`, so
 * schema names and credentials do not cross a network in the clear by accident. `verify-full` and
 * `verify-ca` also check the certificate. `require` encrypts without checking it, as libpq does.
 */
export function resolveTls(parsed: ParsedDbUrl): DbTls {
	switch (parsed.ssl) {
		case 'disable':
		case 'false':
		case '0':
		case 'off':
			return false;
		case 'verify-full':
		case 'verify-ca':
			return { rejectUnauthorized: true };
		case '':
			return isLoopbackHost(parsed.host) ? false : { rejectUnauthorized: false };
		default:
			return { rejectUnauthorized: false };
	}
}

/** The label the user and the model see. It has no credentials. */
export function describeConnection(name: string, parsed: ParsedDbUrl): string {
	return `${name} (${parsed.engine} ${parsed.user}@${parsed.host}:${parsed.port}/${parsed.database})`;
}

/**
 * The secret storage key for a connection. It binds the password to the exact target, so a settings entry that
 * points the same name at a different host, port, database or user does not find the saved password.
 */
export function dbSecretKey(name: string, parsed: ParsedDbUrl): string {
	return `teenva.database:${name}:${parsed.engine}://${parsed.user}@${parsed.host}:${parsed.port}/${parsed.database}`;
}

/** Removes the password (and anything that looks like a URL credential) from an error before it is shown. */
export function scrubDbError(message: string, password: string | undefined): string {
	let text = message;
	if (password) {
		text = text.split(password).join('***');
	}
	return text.replace(/(\w+:\/\/[^:/\s@]*):[^@\s]*@/g, '$1:***@');
}

function str(value: unknown): string {
	return value === null || value === undefined ? '' : String(value);
}

function list(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map(str);
	}
	// A driver that does not parse array types returns the literal `{a,b}`.
	const text = str(value);
	return text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1).split(',').filter(Boolean).map(item => item.replace(/^"|"$/g, '')) : [];
}

function qualified(schema: string, name: string): string {
	return schema === 'public' || !schema ? name : `${schema}.${name}`;
}

interface ColumnDraft {
	name: string;
	type: string;
	nullable: boolean;
	primaryKey: boolean;
	references?: { table: string; column: string };
}

function finish(draft: Map<string, { table: DbTable; columns: ColumnDraft[] }>): DbTable[] {
	return [...draft.values()].map(({ table, columns }) => ({ ...table, columns }));
}

function applyFilter(tables: DbTable[], filter: string | undefined, maxTables: number): { tables: DbTable[]; total: number } {
	const needle = (filter ?? '').trim().toLowerCase();
	const matched = needle ? tables.filter(item => item.table.toLowerCase().includes(needle)) : tables;
	return { tables: matched.slice(0, Math.max(1, maxTables)), total: matched.length };
}

export interface IntrospectOptions {
	/** Only tables whose name contains this text. */
	filter?: string;
	maxTables?: number;
	/** Postgres only. Defaults to every schema except the system ones. MySQL uses the connected database. */
	schemas?: string[];
}

/** Postgres catalog (`pg_catalog`). A role sees every table's structure there, not only the ones it can read. */
export async function introspectPostgres(driver: DbDriver, options: IntrospectOptions = {}): Promise<DbStructure> {
	const [info] = await driver.query("SELECT current_database() AS database, current_setting('server_version') AS version");
	const schemas = (options.schemas ?? []).filter(item => item.trim().length > 0);
	const relations = await driver.query(
		`SELECT c.oid::text AS id, n.nspname AS schema, c.relname AS name, c.relkind AS kind
		 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE c.relkind IN ('r', 'p', 'v', 'm')
		   AND n.nspname NOT IN ('pg_catalog', 'information_schema')
		   AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
		   AND NOT c.relispartition
		   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
		   AND ($1::text[] IS NULL OR n.nspname = ANY($1::text[]))
		 ORDER BY n.nspname, c.relname
		 LIMIT ${MAX_CATALOG_TABLES}`,
		[schemas.length > 0 ? schemas : null],
	);
	const byId = new Map<string, { table: DbTable; columns: ColumnDraft[] }>();
	for (const row of relations) {
		const kind = str(row.kind) === 'v' ? 'view' : str(row.kind) === 'm' ? 'materialized view' : 'table';
		byId.set(str(row.id), { table: { table: qualified(str(row.schema), str(row.name)), columns: [], indexes: [], kind }, columns: [] });
	}
	const filtered = applyFilter([...byId.values()].map(item => item.table), options.filter, options.maxTables ?? DEFAULT_MAX_TABLES);
	const keep = new Set(filtered.tables.map(item => item.table));
	const ids = [...byId.entries()].filter(([, item]) => keep.has(item.table.table)).map(([id]) => id);
	if (ids.length > 0) {
		const columns = await driver.query(
			`SELECT a.attrelid::text AS rel, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull
			 FROM pg_attribute a WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
			 ORDER BY a.attrelid, a.attnum`,
			[ids],
		);
		for (const row of columns) {
			byId.get(str(row.rel))?.columns.push({ name: str(row.name), type: str(row.type), nullable: row.notnull !== true, primaryKey: false });
		}
		const constraints = await driver.query(
			`SELECT con.conrelid::text AS rel, con.contype AS type,
			        (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
			           JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum) AS cols,
			        con.confrelid::text AS ref_rel, fn.nspname AS ref_schema, fc.relname AS ref_table,
			        (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
			           JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum) AS ref_cols
			 FROM pg_constraint con
			 LEFT JOIN pg_class fc ON fc.oid = con.confrelid
			 LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
			 WHERE con.contype IN ('p', 'f') AND con.conrelid = ANY($1::oid[])`,
			[ids],
		);
		for (const row of constraints) {
			const entry = byId.get(str(row.rel));
			if (!entry) {
				continue;
			}
			const cols = list(row.cols);
			if (str(row.type) === 'p') {
				for (const column of entry.columns) {
					if (cols.includes(column.name)) {
						column.primaryKey = true;
						column.nullable = false;
					}
				}
			} else {
				const refCols = list(row.ref_cols);
				const target = qualified(str(row.ref_schema), str(row.ref_table));
				cols.forEach((name, index) => {
					const column = entry.columns.find(item => item.name === name);
					if (column) {
						column.references = { table: target, column: refCols[index] ?? '' };
					}
				});
			}
		}
		const indexes = await driver.query(
			`SELECT i.indrelid::text AS rel, ic.relname AS name, i.indisunique AS "unique"
			 FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
			 WHERE i.indrelid = ANY($1::oid[]) AND NOT i.indisprimary
			 ORDER BY ic.relname`,
			[ids],
		);
		for (const row of indexes) {
			byId.get(str(row.rel))?.table.indexes.push(`${row.unique === true ? 'unique ' : ''}${str(row.name)}`);
		}
	}
	const kept = new Set(ids);
	const tables = finish(new Map([...byId.entries()].filter(([id]) => kept.has(id)).map(([id, item]) => [id, { table: item.table, columns: item.columns }])));
	return {
		engine: 'postgres',
		database: str(info?.database),
		version: str(info?.version).split(' ')[0],
		tables,
		total: filtered.total,
		truncated: filtered.total > tables.length,
	};
}

/** MySQL and MariaDB `information_schema`, limited to the connected database. */
export async function introspectMysql(driver: DbDriver, options: IntrospectOptions = {}): Promise<DbStructure> {
	const [info] = await driver.query('SELECT DATABASE() AS db, VERSION() AS version');
	const database = str(info?.db);
	if (!database) {
		throw new Error('The connection has no default database. Put the database name in the URL.');
	}
	const relations = await driver.query(
		`SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES
		 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE IN ('BASE TABLE', 'VIEW')
		 ORDER BY TABLE_NAME LIMIT ${MAX_CATALOG_TABLES}`,
	);
	const byName = new Map<string, { table: DbTable; columns: ColumnDraft[] }>();
	for (const row of relations) {
		byName.set(str(row.name), { table: { table: str(row.name), columns: [], indexes: [], kind: str(row.type) === 'VIEW' ? 'view' : 'table' }, columns: [] });
	}
	const filtered = applyFilter([...byName.values()].map(item => item.table), options.filter, options.maxTables ?? DEFAULT_MAX_TABLES);
	const keep = new Set(filtered.tables.map(item => item.table));
	if (keep.size > 0) {
		const columns = await driver.query(
			`SELECT TABLE_NAME AS tbl, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey
			 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`,
		);
		for (const row of columns) {
			const entry = keep.has(str(row.tbl)) ? byName.get(str(row.tbl)) : undefined;
			if (entry) {
				const primaryKey = str(row.ckey) === 'PRI';
				entry.columns.push({ name: str(row.name), type: str(row.type), nullable: str(row.nullable) === 'YES' && !primaryKey, primaryKey });
			}
		}
		const foreign = await driver.query(
			`SELECT TABLE_NAME AS tbl, COLUMN_NAME AS name, REFERENCED_TABLE_NAME AS ref_table, REFERENCED_COLUMN_NAME AS ref_column
			 FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`,
		);
		for (const row of foreign) {
			const column = byName.get(str(row.tbl))?.columns.find(item => item.name === str(row.name));
			if (column && keep.has(str(row.tbl))) {
				column.references = { table: str(row.ref_table), column: str(row.ref_column) };
			}
		}
		const indexes = await driver.query(
			`SELECT TABLE_NAME AS tbl, INDEX_NAME AS name, MIN(NON_UNIQUE) AS non_unique FROM information_schema.STATISTICS
			 WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME <> 'PRIMARY' GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`,
		);
		for (const row of indexes) {
			if (keep.has(str(row.tbl))) {
				byName.get(str(row.tbl))?.table.indexes.push(`${Number(row.non_unique) === 0 ? 'unique ' : ''}${str(row.name)}`);
			}
		}
	}
	const tables = finish(new Map([...byName.entries()].filter(([name]) => keep.has(name))));
	return { engine: 'mysql', database, version: str(info?.version), tables, total: filtered.total, truncated: filtered.total > tables.length };
}

export function introspectDatabase(engine: DbEngine, driver: DbDriver, options: IntrospectOptions = {}): Promise<DbStructure> {
	return engine === 'postgres' ? introspectPostgres(driver, options) : introspectMysql(driver, options);
}
