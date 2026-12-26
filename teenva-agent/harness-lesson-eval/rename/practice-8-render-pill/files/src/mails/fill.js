import { readFileSync } from 'node:fs';
import * as components from '../components/index.js';

export function fillMail(name, data) {
	const source = readFileSync(new URL(`../../mails/${name}.html`, import.meta.url), 'utf8').trim();
	return source.replace(/\[\[(\w+)(?::(\w+))?\]\]/g, (_, field, render) => (components[render] ?? String)(data[field]));
}
