import { readFileSync } from 'node:fs';

const read = file => JSON.parse(readFileSync(new URL(`../config/${file}`, import.meta.url), 'utf8'));

export function loadSettings(region) {
	return { ...read('shop.json'), ...(region ? read(`shop.${region}.json`) : {}) };
}
