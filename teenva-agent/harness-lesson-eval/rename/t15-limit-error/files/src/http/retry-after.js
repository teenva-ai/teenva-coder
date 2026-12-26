import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../../config/retry.yml', import.meta.url), 'utf8').split('\n');
const seconds = new Map(lines.filter(line => /^\w+: \d+$/.test(line)).map(line => line.split(': ')));

export function retryAfter(error) {
	return Number(seconds.get(error.name) ?? 0);
}
