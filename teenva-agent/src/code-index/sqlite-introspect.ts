/** Reads the structure of a SQLite database file: tables, columns, types, keys and foreign keys. Never reads rows. */

import { DatabaseSync } from 'node:sqlite';

export interface SqliteTable {
	table: string;
	columns: Array<{ name: string; type: string; nullable: boolean; primaryKey: boolean; references?: { table: string; column: string } }>;
	indexes: string[];
	rowCount?: number;
}

function quote(identifier: string): string {
	return `"${identifier.replace(/"/g, '""')}"`;
}

/** Opens the file read-only. A path that is not a SQLite database throws. */
export function introspectSqlite(dbPath: string, maxTables = 80): SqliteTable[] {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT ?").all(maxTables) as Array<{ name: string }>;
		return tables.map(({ name }) => {
			const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
			const foreign = db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all() as Array<{ from: string; table: string; to: string }>;
			const indexes = db.prepare(`PRAGMA index_list(${quote(name)})`).all() as Array<{ name: string; unique: number }>;
			const refs = new Map(foreign.map(item => [item.from, { table: item.table, column: item.to || '' }]));
			return {
				table: name,
				columns: columns.map(column => ({
					name: column.name,
					type: column.type,
					nullable: column.notnull === 0 && column.pk === 0,
					primaryKey: column.pk > 0,
					...(refs.has(column.name) ? { references: refs.get(column.name) } : {}),
				})),
				indexes: indexes.map(item => `${item.unique ? 'unique ' : ''}${item.name}`),
			};
		});
	} finally {
		db.close();
	}
}
