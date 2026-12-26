import { readFileSync } from 'node:fs';
import * as formatters from '../format/index.js';

const template = readFileSync(new URL('./shelf.txt', import.meta.url), 'utf8').trim();

export function shelfLabel(product) {
	return template.replace(/\{(\w+)(?:\|(\w+))?\}/g, (_, field, format) => (formatters[format] ?? String)(product[field]));
}
