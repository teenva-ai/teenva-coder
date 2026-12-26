import { readFileSync } from 'node:fs';
import { createPool } from '../http/pool.js';

export function reportingPool() {
	const { reports } = JSON.parse(readFileSync(new URL('./pools.json', import.meta.url), 'utf8'));
	return createPool(reports);
}
