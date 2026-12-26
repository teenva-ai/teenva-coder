import { STEPS } from './steps.js';

export function runMigrationsDry(db) {
	return STEPS.filter(step => !db.applied.includes(step));
}

export function runMigrations(db) {
	const pending = runMigrationsDry(db);
	db.applied.push(...pending);
	return pending;
}
