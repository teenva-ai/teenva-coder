import { readFileSync } from 'node:fs';

const rules = JSON.parse(readFileSync(new URL('../../config/macros.json', import.meta.url), 'utf8'));

export function macros() {
	const plugin = { name: 'macros' };
	for (const { hook, find, replace } of rules) {
		const previous = plugin[hook];
		plugin[hook] = note => {
			const current = previous?.(note) ?? note;
			return { ...current, text: current.text.replaceAll(find, replace) };
		};
	}
	return plugin;
}
