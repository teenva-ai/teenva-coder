import { readFileSync } from 'node:fs';
import { createPool } from '../http/pool.js';

const pools = JSON.parse(readFileSync(new URL('./pools.json', import.meta.url), 'utf8'));

export function databasePool(settings) {
	return createPool({ ...pools.main, size: settings.connections });
}
