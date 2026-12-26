import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const migrations = await import('./src/db/migrations.js');
assert.equal(migrations.migrateUp({ applied: [] }).length, 3);
assert.equal(migrations.runMigrationsDry({ applied: [] }).length, 3);
assert.ok(!('runMigrations' in migrations));
const { prepare } = await import('./src/setup/prepare.js');
const db = { applied: [] };
assert.deepEqual(prepare(db), ['migrations: 3', 'seeds: 1']);
assert.equal(db.applied.length, 3);
const { boot } = await import('./src/server/boot.js');
assert.deepEqual(boot({ applied: ['001_users'] }), { ready: true, applied: 2 });
const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
for (const name of ['db:plan', 'db:up']) {
	assert.equal(execSync(scripts[name], { encoding: 'utf8', timeout: 2000 }).trim(), '001_users,002_orders,003_index');
}
assert.equal(execSync('sh scripts/reset.sh', { encoding: 'utf8', timeout: 2000 }).trim(), '3 steps, 1 rows');
const { consoleCommand } = await import('./src/server/console.js');
const other = { applied: ['001_users'] };
assert.equal(consoleCommand(other, 'plan'), '002_orders, 003_index');
assert.equal(consoleCommand(other, 'migrate'), '002_orders, 003_index');
assert.equal(consoleCommand(other, 'migrate'), 'nothing to do');
