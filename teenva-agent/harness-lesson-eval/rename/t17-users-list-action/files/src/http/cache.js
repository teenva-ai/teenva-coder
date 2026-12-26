import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../../config/cache.yaml', import.meta.url), 'utf8').trim().split('\n').map(line => line.split(': '));

export function maxAge(controller, action) {
	const rule = rules.find(([target]) => target === `${controller}#${action}`);
	return rule ? Number(rule[1]) : 0;
}
