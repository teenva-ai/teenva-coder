import { readFileSync } from 'node:fs';
import * as permissions from './permissions.js';

export function tokenUser(name) {
	const lines = readFileSync(new URL('../../config/tokens.yaml', import.meta.url), 'utf8').trim().split('\n');
	const entry = lines.map(line => line.split(': ')).find(([token]) => token === name);
	return { name, permissions: entry[1].split(' ').map(key => permissions[key]).filter(Boolean) };
}
