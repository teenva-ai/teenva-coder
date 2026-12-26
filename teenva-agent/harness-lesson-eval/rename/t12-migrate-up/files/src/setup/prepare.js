import { readFileSync } from 'node:fs';
import * as db from '../db/index.js';

const stages = JSON.parse(readFileSync(new URL('./stages.json', import.meta.url), 'utf8'));

export function prepare(target) {
	const done = [];
	for (const { module, run } of stages) {
		const task = db[module][run];
		if (task) done.push(`${module}: ${task(target).length}`);
	}
	return done;
}
