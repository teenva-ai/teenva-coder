import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	dbSecretKey,
	describeConnection,
	formatDatabase,
	introspectMysql,
	introspectPostgres,
	parseDbUrl,
	resolveTls,
	scrubDbError,
	type DbDriver,
} from '../src/index.ts';

type Row = Record<string, unknown>;

/** A driver that answers each statement by a fragment of its SQL and records everything it was asked. */
function fakeDriver(answers: Array<[string, Row[]]>): DbDriver & { sql: string[]; params: unknown[][] } {
	const sql: string[] = [];
	const params: unknown[][] = [];
	return {
		sql,
		params,
		async query(text, values) {
			sql.push(text);
			params.push(values ?? []);
			const hit = answers.find(([fragment]) => text.includes(fragment));
			assert.ok(hit, `unexpected statement: ${text.slice(0, 80)}`);
			return hit[1];
		},
		async close() {},
	};
}

describe('parseDbUrl', () => {
	it('reads engine, host, port, database and user', () => {
		const parsed = parseDbUrl('postgresql://app_ro@db.internal:6543/shop?sslmode=verify-full');
		assert.deepEqual(parsed, { engine: 'postgres', host: 'db.internal', port: 6543, database: 'shop', user: 'app_ro', ssl: 'verify-full' });
		assert.equal(parseDbUrl('mysql://reader@localhost/app').port, 3306);
		assert.equal(parseDbUrl('mariadb://reader@localhost/app').engine, 'mysql');
		assert.equal(parseDbUrl('postgres://u@[::1]:5433/d').host, '::1');
	});

	it('refuses a password, a missing part, or another scheme', () => {
		assert.throws(() => parseDbUrl('postgresql://u:secret@h/d'), /Remove the password/);
		assert.throws(() => parseDbUrl('postgresql://h/d'), /no user/);
		assert.throws(() => parseDbUrl('postgresql://u@h'), /no database/);
		assert.throws(() => parseDbUrl('redis://u@h/0'), /Unsupported/);
		assert.throws(() => parseDbUrl('not a url'), /not valid/);
		assert.throws(() => parseDbUrl('postgresql://u@h:99999/d'), /invalid|not valid/);
	});

	it('encrypts remote hosts by default and honours the explicit modes', () => {
		assert.equal(resolveTls(parseDbUrl('postgresql://u@localhost/d')), false);
		assert.equal(resolveTls(parseDbUrl('postgresql://u@127.0.0.1/d')), false);
		assert.deepEqual(resolveTls(parseDbUrl('postgresql://u@db.example.com/d')), { rejectUnauthorized: false });
		assert.equal(resolveTls(parseDbUrl('postgresql://u@db.example.com/d?sslmode=disable')), false);
		assert.deepEqual(resolveTls(parseDbUrl('postgresql://u@db.example.com/d?sslmode=verify-full')), { rejectUnauthorized: true });
		assert.deepEqual(resolveTls(parseDbUrl('mysql://u@db.example.com/d?ssl=true')), { rejectUnauthorized: false });
		assert.equal(resolveTls(parseDbUrl('mysql://u@db.example.com/d?ssl=disable')), false);
	});

	it('binds a saved password to the exact target and never prints credentials', () => {
		const a = parseDbUrl('postgresql://u@good.example.com/d');
		const b = parseDbUrl('postgresql://u@evil.example.com/d');
		assert.notEqual(dbSecretKey('prod', a), dbSecretKey('prod', b));
		assert.equal(describeConnection('prod', a), 'prod (postgres u@good.example.com:5432/d)');
		assert.equal(scrubDbError('password authentication failed for hunter2', 'hunter2'), 'password authentication failed for ***');
		assert.equal(scrubDbError('bad postgresql://u:topsecret@h/d', undefined), 'bad postgresql://u:***@h/d');
	});
});

describe('introspectPostgres', () => {
	const relations = [
		{ id: '1', schema: 'public', name: 'orders', kind: 'r' },
		{ id: '2', schema: 'public', name: 'users', kind: 'r' },
		{ id: '3', schema: 'billing', name: 'invoice_totals', kind: 'v' },
	];
	const answers: Array<[string, Row[]]> = [
		['current_database()', [{ database: 'shop', version: '16.4' }]],
		['FROM pg_class c JOIN pg_namespace', relations],
		['FROM pg_attribute a', [
			{ rel: '1', name: 'id', type: 'integer', notnull: true },
			{ rel: '1', name: 'user_id', type: 'integer', notnull: true },
			{ rel: '1', name: 'note', type: 'text', notnull: false },
			{ rel: '2', name: 'id', type: 'integer', notnull: true },
			{ rel: '2', name: 'email', type: 'text', notnull: false },
			{ rel: '3', name: 'total', type: 'numeric(10,2)', notnull: false },
		]],
		['FROM pg_constraint con', [
			{ rel: '1', type: 'p', cols: ['id'], ref_rel: '0', ref_schema: null, ref_table: null, ref_cols: null },
			{ rel: '1', type: 'f', cols: ['user_id'], ref_rel: '2', ref_schema: 'public', ref_table: 'users', ref_cols: ['id'] },
			{ rel: '2', type: 'p', cols: '{id}', ref_rel: '0', ref_schema: null, ref_table: null, ref_cols: null },
		]],
		['FROM pg_index i', [
			{ rel: '1', name: 'orders_user_idx', unique: false },
			{ rel: '2', name: 'users_email_key', unique: true },
		]],
	];

	it('maps columns, primary and foreign keys, indexes and views', async () => {
		const driver = fakeDriver(answers);
		const result = await introspectPostgres(driver);
		assert.equal(result.database, 'shop');
		assert.equal(result.total, 3);
		assert.equal(result.truncated, false);
		const [orders, users, view] = result.tables;
		assert.equal(orders.table, 'orders');
		assert.deepEqual(orders.columns.map(c => [c.name, c.primaryKey, c.nullable]), [['id', true, false], ['user_id', false, false], ['note', false, true]]);
		assert.deepEqual(orders.columns[1].references, { table: 'users', column: 'id' });
		assert.deepEqual(orders.indexes, ['orders_user_idx']);
		assert.deepEqual(users.indexes, ['unique users_email_key']);
		assert.equal(users.columns[0].primaryKey, true, 'a driver that returns the array literal still works');
		assert.equal(view.table, 'billing.invoice_totals');
		assert.equal(view.kind, 'view');
	});

	it('sends schemas as a parameter and never splices text into SQL', async () => {
		const driver = fakeDriver(answers);
		await introspectPostgres(driver, { schemas: ["public'; DROP TABLE users;--"], filter: "x'; DROP" });
		assert.deepEqual(driver.params[1], [["public'; DROP TABLE users;--"]]);
		for (const statement of driver.sql) {
			assert.ok(!/DROP/i.test(statement));
			assert.match(statement.trim(), /^SELECT/);
		}
	});

	it('filters by table name and reports how many tables were left out', async () => {
		const driver = fakeDriver(answers);
		const filtered = await introspectPostgres(driver, { filter: 'user' });
		assert.deepEqual(filtered.tables.map(t => t.table), ['users']);
		assert.equal(filtered.total, 1);
		const capped = await introspectPostgres(fakeDriver(answers), { maxTables: 2 });
		assert.equal(capped.tables.length, 2);
		assert.equal(capped.total, 3);
		assert.equal(capped.truncated, true);
		assert.match(formatDatabase('shop (postgres)', capped), /1 more tables and views not shown/);
	});

	it('reads columns only for the tables it keeps', async () => {
		const driver = fakeDriver(answers);
		await introspectPostgres(driver, { filter: 'orders' });
		assert.deepEqual(driver.params[2], [['1']]);
	});
});

describe('introspectMysql', () => {
	const answers: Array<[string, Row[]]> = [
		['SELECT DATABASE() AS db', [{ db: 'shop', version: '8.0.36' }]],
		['FROM information_schema.TABLES', [{ name: 'orders', type: 'BASE TABLE' }, { name: 'users', type: 'BASE TABLE' }, { name: 'v_totals', type: 'VIEW' }]],
		['FROM information_schema.COLUMNS', [
			{ tbl: 'orders', name: 'id', type: 'int', nullable: 'NO', ckey: 'PRI' },
			{ tbl: 'orders', name: 'user_id', type: 'int', nullable: 'NO', ckey: 'MUL' },
			{ tbl: 'orders', name: 'note', type: 'text', nullable: 'YES', ckey: '' },
			{ tbl: 'users', name: 'id', type: 'int', nullable: 'NO', ckey: 'PRI' },
		]],
		['FROM information_schema.KEY_COLUMN_USAGE', [{ tbl: 'orders', name: 'user_id', ref_table: 'users', ref_column: 'id' }]],
		['FROM information_schema.STATISTICS', [{ tbl: 'orders', name: 'orders_user_idx', non_unique: 1 }, { tbl: 'users', name: 'email', non_unique: 0 }]],
	];

	it('maps columns, keys, indexes and views', async () => {
		const result = await introspectMysql(fakeDriver(answers));
		assert.equal(result.version, '8.0.36');
		assert.deepEqual(result.tables.map(t => [t.table, t.kind]), [['orders', 'table'], ['users', 'table'], ['v_totals', 'view']]);
		const orders = result.tables[0];
		assert.deepEqual(orders.columns.map(c => [c.name, c.primaryKey, c.nullable]), [['id', true, false], ['user_id', false, false], ['note', false, true]]);
		assert.deepEqual(orders.columns[1].references, { table: 'users', column: 'id' });
		assert.deepEqual(orders.indexes, ['orders_user_idx']);
		assert.deepEqual(result.tables[1].indexes, ['unique email']);
	});

	it('needs a default database', async () => {
		await assert.rejects(() => introspectMysql(fakeDriver([['SELECT DATABASE() AS db', [{ db: null, version: '8' }]]])), /no default database/);
	});
});

describe('formatDatabase', () => {
	it('labels views, shows keys, and says when nothing matched', async () => {
		const driver = fakeDriver([
			['current_database()', [{ database: 'shop', version: '16' }]],
			['FROM pg_class c JOIN pg_namespace', [{ id: '9', schema: 'public', name: 'v', kind: 'v' }]],
			['FROM pg_attribute a', [{ rel: '9', name: 'n', type: 'integer', notnull: false }]],
			['FROM pg_constraint con', []],
			['FROM pg_index i', []],
		]);
		const text = formatDatabase('shop (postgres u@h:5432/shop)', await introspectPostgres(driver));
		assert.match(text, /^Live schema of shop \(postgres u@h:5432\/shop\), postgres 16 \(read-only; no rows were read\):/);
		assert.match(text, /v {2}\(view\)\n {2}n integer/);
		const empty = await introspectPostgres(fakeDriver([
			['current_database()', [{ database: 'shop', version: '16' }]],
			['FROM pg_class c JOIN pg_namespace', []],
		]));
		assert.match(formatDatabase('shop', empty), /has no tables or views/);
	});
});
