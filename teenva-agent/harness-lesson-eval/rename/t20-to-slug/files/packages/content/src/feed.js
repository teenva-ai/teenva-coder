import { readFileSync } from 'node:fs';
import * as text from '../../text/src/index.js';

const lines = readFileSync(new URL('../feeds.yaml', import.meta.url), 'utf8').trim().split('\n');

export function feedEntry(feed, path) {
	const [, rules] = lines.map(line => line.split(': ')).find(([name]) => name === feed);
	return Object.fromEntries(rules.split(' ').map(rule => rule.split('=')).map(([key, name]) => [key, (text[name] ?? String)(path)]));
}
