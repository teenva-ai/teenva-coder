import { readFileSync } from 'node:fs';
import { valueAt } from './value.js';

const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));

export function play(name, steps) {
	return Array.from({ length: steps + 1 }, (_, i) => valueAt(presets[name], i / steps));
}
