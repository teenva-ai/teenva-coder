import { readFileSync } from 'node:fs';
import { variables } from './variables.js';

export function buildStyles(file, theme) {
	const values = variables(theme);
	const css = readFileSync(new URL(`../../styles/${file}.css`, import.meta.url), 'utf8').trim();
	return css.replace(/var\((--[a-z-]+)\)/g, (_, name) => values.get(name) ?? 'inherit');
}
