import { migrateUp } from '../db/migrations.js';

export function boot(db) {
	const applied = migrateUp(db);
	return { ready: true, applied: applied.length };
}
