import { readFileSync } from 'node:fs';

const buttons = JSON.parse(readFileSync(new URL('./toolbar.json', import.meta.url), 'utf8'));

export function press(draft, label) {
	const button = buttons.find(entry => entry.label === label);
	return draft[button.command]?.() ?? null;
}
