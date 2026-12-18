/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { readDatabaseConfig } from './databaseConfig';

describe('readDatabaseConfig', () => {
	it('reads valid entries and keeps the schema filter', () => {
		const config = readDatabaseConfig([
			{ name: 'app', url: 'postgresql://ro@localhost:5432/app', schemas: ['public', 'billing', 7, ''] },
			{ name: 'legacy', url: 'mysql://ro@10.0.0.5/legacy' },
		]);
		expect(config.problems).toEqual([]);
		expect(config.entries.map(entry => entry.name)).toEqual(['app', 'legacy']);
		expect(config.entries[0].schemas).toEqual(['public', 'billing']);
		expect(config.entries[1].parsed.port).toBe(3306);
	});

	it('reports a bad entry without dropping the good ones', () => {
		const config = readDatabaseConfig([
			{ name: 'ok', url: 'postgresql://ro@h/d' },
			{ name: 'has password', url: 'postgresql://ro@h/d' },
			{ name: 'pw', url: 'postgresql://ro:secret@h/d' },
			{ name: 'ok', url: 'postgresql://ro@h/d' },
			{ name: 'nourl' },
			'nonsense',
		]);
		expect(config.entries.map(entry => entry.name)).toEqual(['ok']);
		expect(config.problems).toHaveLength(5);
		expect(config.problems.join('\n')).toContain('Remove the password');
		expect(config.problems.join('\n')).toContain('the name is used twice');
		expect(config.problems.join('\n')).not.toContain('secret');
	});

	it('treats a missing setting as no connections and a wrong type as a problem', () => {
		expect(readDatabaseConfig(undefined)).toEqual({ entries: [], problems: [] });
		expect(readDatabaseConfig({}).problems).toHaveLength(1);
	});
});
