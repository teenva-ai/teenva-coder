import { readFileSync } from 'node:fs';
import { chain } from '../middleware/chain.js';

const pages = JSON.parse(readFileSync(new URL('./pages.json', import.meta.url), 'utf8'));

function guards(level) {
	return level ? [`require${level[0].toUpperCase()}${level.slice(1)}`] : [];
}

export const staticPages = Object.fromEntries(
	Object.entries(pages).map(([path, { text, level }]) => [path, chain(guards(level), () => text)]),
);
