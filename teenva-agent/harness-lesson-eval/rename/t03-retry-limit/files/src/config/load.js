import { readFileSync } from 'node:fs';
import { fromEnv } from './env.js';
import { onlyKnown } from './schema.js';

function read(name) {
	return JSON.parse(readFileSync(new URL(`../../config/${name}.json`, import.meta.url), 'utf8'));
}

export function loadConfig(stage, env = {}) {
	return onlyKnown({ ...read('default'), ...read(stage), ...fromEnv(env) });
}
