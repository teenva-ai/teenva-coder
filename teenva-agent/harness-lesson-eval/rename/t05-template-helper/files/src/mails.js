import { readFileSync } from 'node:fs';
import { renderFile, renderText } from './render.js';

const subjects = JSON.parse(readFileSync(new URL('./subjects.json', import.meta.url), 'utf8'));

export function buildMail(name, data) {
	return { subject: renderText(subjects[name], data), body: renderFile(name, data) };
}
