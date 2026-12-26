import { runMigrations } from '../db/migrations.js';

export function boot(db) {
	const applied = runMigrations(db);
	return { ready: true, applied: applied.length };
}
