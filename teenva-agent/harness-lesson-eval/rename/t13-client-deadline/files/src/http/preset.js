import { readFileSync } from 'node:fs';
import { createClient } from './client.js';

const presets = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));

export function presetClient(name, overrides) {
	return createClient({ ...presets[name], ...overrides });
}
