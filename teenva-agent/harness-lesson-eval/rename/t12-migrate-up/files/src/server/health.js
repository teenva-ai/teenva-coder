import { migrations } from '../db/index.js';

export function health(db) {
	return migrations.runMigrationsDry(db).length === 0 ? 'ok' : 'migrations pending';
}
