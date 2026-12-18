/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseDbUrl, type ParsedDbUrl } from '../../../../../teenva-agent/src/index.ts';

/** Validation of the `teenva.agent.databases` setting. It does not import the editor API. */

export const DATABASES_SETTING = 'teenva.agent.databases';

export interface DatabaseEntry {
	name: string;
	parsed: ParsedDbUrl;
	schemas: string[];
}

export interface DatabaseConfig {
	entries: DatabaseEntry[];
	/** One line per setting entry that could not be used, so the user can fix it. */
	problems: string[];
}

const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,40}$/;

export function readDatabaseConfig(raw: unknown): DatabaseConfig {
	const entries: DatabaseEntry[] = [];
	const problems: string[] = [];
	if (raw === undefined || raw === null) {
		return { entries, problems };
	}
	if (!Array.isArray(raw)) {
		return { entries, problems: [`${DATABASES_SETTING} must be a list.`] };
	}
	const seen = new Set<string>();
	raw.forEach((item, index) => {
		const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
		const name = typeof record.name === 'string' ? record.name.trim() : '';
		const label = name || `entry ${index + 1}`;
		if (!NAME_PATTERN.test(name)) {
			problems.push(`${label}: "name" must be 1 to 40 letters, digits, dot, dash or underscore.`);
			return;
		}
		if (seen.has(name)) {
			problems.push(`${label}: the name is used twice.`);
			return;
		}
		seen.add(name);
		try {
			const parsed = parseDbUrl(typeof record.url === 'string' ? record.url : '');
			const schemas = Array.isArray(record.schemas) ? record.schemas.filter((value): value is string => typeof value === 'string' && value.trim().length > 0) : [];
			entries.push({ name, parsed, schemas });
		} catch (error) {
			problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
		}
	});
	return { entries, problems };
}

