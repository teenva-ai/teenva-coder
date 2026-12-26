import { readFileSync } from 'node:fs';

const entries = JSON.parse(readFileSync(new URL('../../config/warmup.json', import.meta.url), 'utf8'));

export function warmUp(client) {
	let loaded = 0;
	for (const { method, id } of entries) {
		if (typeof client[method] !== 'function') continue;
		client[method](id);
		loaded++;
	}
	return loaded;
}
