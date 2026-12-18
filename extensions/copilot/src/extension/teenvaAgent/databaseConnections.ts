/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import {
	DEFAULT_MAX_TABLES,
	dbSecretKey,
	describeConnection,
	formatDatabase,
	introspectDatabase,
	resolveTls,
	scrubDbError,
	type DbDriver,
	type DbStructure,
} from '../../../../../teenva-agent/src/index.ts';
import { DATABASES_SETTING, readDatabaseConfig, type DatabaseConfig, type DatabaseEntry } from './databaseConfig';
import { openDatabaseDriver } from './databaseDrivers';

/**
 * Live Postgres and MySQL structure for the repo_intel tool.
 *
 * Connections come from the user-level `teenva.agent.databases` setting (machine scope, so a repository's
 * workspace settings cannot add or redirect one). Passwords live in the editor's secret storage, keyed to the
 * exact host, port, database and user. Sessions are read-only, time-limited, encrypted for remote hosts and
 * only run fixed catalog queries. No table rows are ever read.
 */

const TOTAL_TIMEOUT_MS = 25_000;
const CACHE_TTL_MS = 20_000;

let secretStorage: vscode.SecretStorage | undefined;

/** Called once from activation. Without it no password can be stored or read. */
export function setDatabaseSecretStorage(storage: vscode.SecretStorage): void {
	secretStorage = storage;
}

export function databaseConfig(): DatabaseConfig {
	return readDatabaseConfig(vscode.workspace.getConfiguration().get<unknown>(DATABASES_SETTING));
}

function setupHelp(config: DatabaseConfig): string {
	const lines = config.entries.length === 0
		? ['No database connection is configured.']
		: [`Configured connections: ${config.entries.map(entry => entry.name).join(', ')}.`];
	if (config.problems.length > 0) {
		lines.push('Problems in teenva.agent.databases:', ...config.problems.map(problem => `- ${problem}`));
	}
	if (config.entries.length === 0) {
		lines.push(
			'The user can add one in their user settings (it is not read from workspace settings):',
			'"teenva.agent.databases": [{ "name": "app", "url": "postgresql://readonly_user@localhost:5432/appdb" }]',
			'Then run "Teenva AI: Set Database Password". Use a read-only role. Do not ask the user to paste a password into chat.',
		);
	}
	return lines.join('\n');
}

function transportHint(entry: DatabaseEntry, message: string): string {
	if (/ssl|tls/i.test(message) && resolveTls(entry.parsed) !== false) {
		return `${message} A remote host is connected over TLS unless the URL ends with ?${entry.parsed.engine === 'postgres' ? 'sslmode' : 'ssl'}=disable.`;
	}
	return message;
}

const cache = new Map<string, { at: number; structure: DbStructure }>();

/** Connects, reads the structure and always closes. Errors carry no password. */
export async function introspectEntry(entry: DatabaseEntry, filter?: string, maxTables = DEFAULT_MAX_TABLES): Promise<DbStructure> {
	const key = `${entry.name}|${filter ?? ''}|${maxTables}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
		return hit.structure;
	}
	const password = await secretStorage?.get(dbSecretKey(entry.name, entry.parsed));
	let driver: DbDriver | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const work = (async () => {
			driver = await openDatabaseDriver(entry.parsed, password);
			return introspectDatabase(entry.parsed.engine, driver, { filter, maxTables, schemas: entry.schemas });
		})();
		const limit = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(`timed out after ${TOTAL_TIMEOUT_MS / 1000} seconds`)), TOTAL_TIMEOUT_MS);
		});
		const structure = await Promise.race([work, limit]);
		cache.set(key, { at: Date.now(), structure });
		return structure;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(transportHint(entry, scrubDbError(message, password)));
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
		await driver?.close().catch(() => undefined);
	}
}

/** The text the repo_intel tool returns for kind "database". */
export async function describeDatabase(connection: string | undefined, filter: string | undefined): Promise<string> {
	const config = databaseConfig();
	if (config.entries.length === 0) {
		return setupHelp(config);
	}
	const wanted = connection?.trim();
	const entry = wanted ? config.entries.find(item => item.name === wanted) : config.entries.length === 1 ? config.entries[0] : undefined;
	if (!entry) {
		return `${wanted ? `No connection named "${wanted}". ` : 'Several connections are configured. '}Pass "connection" as one of: ${config.entries.map(item => item.name).join(', ')}.`;
	}
	try {
		const structure = await introspectEntry(entry, filter?.trim() || undefined);
		return formatDatabase(describeConnection(entry.name, entry.parsed), structure);
	} catch (error) {
		return `Could not read the structure of ${describeConnection(entry.name, entry.parsed)}: ${error instanceof Error ? error.message : String(error)}\nIf the password is missing or wrong, ask the user to run "Teenva AI: Set Database Password".`;
	}
}

async function pickEntry(placeHolder: string): Promise<DatabaseEntry | undefined> {
	const config = databaseConfig();
	if (config.entries.length === 0) {
		void vscode.window.showWarningMessage(`Add a connection to ${DATABASES_SETTING} in your user settings first.${config.problems.length > 0 ? ` ${config.problems[0]}` : ''}`);
		return undefined;
	}
	if (config.entries.length === 1) {
		return config.entries[0];
	}
	const picked = await vscode.window.showQuickPick(
		config.entries.map(entry => ({ label: entry.name, description: describeConnection(entry.name, entry.parsed), entry })),
		{ placeHolder },
	);
	return picked?.entry;
}

let registered = false;

function registerDatabaseCommands(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.commands.registerCommand('teenva.ai.setDatabasePassword', async () => {
		const entry = await pickEntry('Database connection to set the password for');
		if (!entry) {
			return;
		}
		if (!secretStorage) {
			void vscode.window.showErrorMessage('Teenva AI: secret storage is not available yet. Reload the window and try again.');
			return;
		}
		const password = await vscode.window.showInputBox({
			prompt: `Password for ${describeConnection(entry.name, entry.parsed)}. Use a read-only role. It is kept in the editor's secret storage.`,
			password: true,
			ignoreFocusOut: true,
		});
		if (password === undefined) {
			return;
		}
		await secretStorage.store(dbSecretKey(entry.name, entry.parsed), password);
		cache.clear();
		void vscode.window.showInformationMessage(`Saved the password for ${entry.name}. Run "Teenva AI: Test Database Connection" to check it.`);
	});
	vscode.commands.registerCommand('teenva.ai.clearDatabasePassword', async () => {
		const entry = await pickEntry('Database connection to forget the password for');
		if (!entry || !secretStorage) {
			return;
		}
		await secretStorage.delete(dbSecretKey(entry.name, entry.parsed));
		cache.clear();
		void vscode.window.showInformationMessage(`Removed the saved password for ${entry.name}.`);
	});
	vscode.commands.registerCommand('teenva.ai.testDatabaseConnection', async () => {
		const entry = await pickEntry('Database connection to test');
		if (!entry) {
			return;
		}
		cache.clear();
		try {
			const structure = await introspectEntry(entry, undefined, 1);
			void vscode.window.showInformationMessage(`Connected to ${describeConnection(entry.name, entry.parsed)} (${structure.engine} ${structure.version}). ${structure.total} tables and views found. No rows were read.`);
		} catch (error) {
			void vscode.window.showErrorMessage(`Teenva AI: could not connect to ${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	});
}

registerDatabaseCommands();
