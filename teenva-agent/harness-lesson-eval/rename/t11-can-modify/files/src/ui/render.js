import { readFileSync } from 'node:fs';
import { isAllowed } from '../auth/check.js';

export function renderPage(user) {
	const lines = readFileSync(new URL('../../templates/page.html', import.meta.url), 'utf8').trim().split('\n');
	return lines.filter(line => {
		const needs = /data-needs="(\w+)"/.exec(line);
		return !needs || isAllowed(user, needs[1]);
	}).map(line => line.replace(/ data-needs="\w+"/, '')).join('\n');
}
