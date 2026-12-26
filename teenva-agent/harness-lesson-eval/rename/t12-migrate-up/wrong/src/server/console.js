import * as migrations from '../db/migrations.js';

const COMMANDS = { plan: 'runMigrationsDry', migrate: 'migrateUp' };

export function consoleCommand(db, name) {
	const command = migrations[COMMANDS[name]];
	return command ? command(db).join(', ') || 'nothing to do' : `cannot run ${name}`;
}
