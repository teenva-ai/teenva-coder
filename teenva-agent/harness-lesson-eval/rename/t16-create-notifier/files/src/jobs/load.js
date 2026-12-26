import { readFileSync } from 'node:fs';

export async function loadJob(name) {
	const lines = readFileSync(new URL('./jobs.txt', import.meta.url), 'utf8').trim().split('\n');
	const [, path, exported] = lines.map(line => line.split(/\s+/)).find(([job]) => job === name);
	const module = await import(new URL(path, import.meta.url));
	return module[exported] ?? null;
}
