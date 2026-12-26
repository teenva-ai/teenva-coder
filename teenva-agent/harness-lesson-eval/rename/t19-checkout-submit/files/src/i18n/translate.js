import { readFileSync } from 'node:fs';

const load = language => JSON.parse(readFileSync(new URL(`../../locales/${language}.json`, import.meta.url), 'utf8'));
const lookup = (texts, key) => key.split('.').reduce((node, part) => node?.[part], texts);

export function translator(language) {
	const texts = load(language);
	const fallback = load('en');
	return key => lookup(texts, key) ?? lookup(fallback, key) ?? key;
}
