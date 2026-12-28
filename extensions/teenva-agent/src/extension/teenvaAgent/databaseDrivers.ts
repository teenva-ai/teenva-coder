/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isLoopbackHost, resolveTls, type DbDriver, type ParsedDbUrl } from '../../../../../teenva-agent/src/index.ts';

/**
 * Opens a read-only, time-limited session with the `pg` or `mysql2` driver. This file does not import the
 * editor API, so it can be exercised against a real server from a plain script.
 */

export const CONNECT_TIMEOUT_MS = 8_000;
export const STATEMENT_TIMEOUT_MS = 10_000;

export async function openDatabaseDriver(parsed: ParsedDbUrl, password: string | undefined): Promise<DbDriver> {
	const tls = resolveTls(parsed);
	if (parsed.engine === 'postgres') {
		const { Client } = await import('pg');
		const client = new Client({
			host: parsed.host,
			port: parsed.port,
			user: parsed.user,
			password,
			database: parsed.database,
			ssl: tls,
			connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
			statement_timeout: STATEMENT_TIMEOUT_MS,
			query_timeout: STATEMENT_TIMEOUT_MS + 2_000,
			application_name: 'teenva-coder',
			// The session itself refuses writes, whatever the role could otherwise do.
			options: `-c default_transaction_read_only=on -c idle_in_transaction_session_timeout=${STATEMENT_TIMEOUT_MS}`,
		});
		client.on('error', () => { /* a dropped idle connection must not crash the extension host */ });
		await client.connect();
		return {
			query: async (sql, params) => (await client.query(sql, params)).rows as Array<Record<string, unknown>>,
			close: () => client.end(),
		};
	}
	const mysql = await import('mysql2/promise');
	const connection = await mysql.createConnection({
		host: parsed.host,
		port: parsed.port,
		user: parsed.user,
		password,
		database: parsed.database,
		ssl: tls === false ? undefined : tls,
		// MySQL 8 logs in with an RSA key it fetches from the server. Over a loopback socket nobody can sit in the
		// middle; for any other host the connection is TLS (the default) or the driver refuses.
		allowPublicKeyRetrieval: tls === false && isLoopbackHost(parsed.host),
		connectTimeout: CONNECT_TIMEOUT_MS,
		multipleStatements: false,
	});
	await connection.query('SET SESSION TRANSACTION READ ONLY');
	// MySQL and MariaDB name the statement time limit differently. Whichever one this server knows is set.
	for (const statement of [`SET SESSION MAX_EXECUTION_TIME=${STATEMENT_TIMEOUT_MS}`, `SET SESSION max_statement_time=${STATEMENT_TIMEOUT_MS / 1000}`]) {
		await connection.query(statement).catch(() => undefined);
	}
	return {
		query: async (sql, params) => {
			const [rows] = await connection.query({ sql, values: params, timeout: STATEMENT_TIMEOUT_MS + 2_000 });
			return rows as Array<Record<string, unknown>>;
		},
		close: () => connection.end(),
	};
}
