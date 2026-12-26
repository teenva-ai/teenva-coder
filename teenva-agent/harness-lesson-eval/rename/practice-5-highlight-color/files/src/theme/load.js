import { readFileSync } from 'node:fs';

export function loadTheme(name) {
	return JSON.parse(readFileSync(new URL(`../../themes/${name}.json`, import.meta.url), 'utf8'));
}
