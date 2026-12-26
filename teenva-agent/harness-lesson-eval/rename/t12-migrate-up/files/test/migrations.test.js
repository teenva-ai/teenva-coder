import test from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations, runMigrationsDry } from '../src/db/migrations.js';

test('applies what is pending', () => {
	const db = { applied: ['001_users'] };
	assert.equal(runMigrationsDry(db).length, 2);
	assert.deepEqual(runMigrations(db), ['002_orders', '003_index']);
	assert.deepEqual(runMigrations(db), []);
});
