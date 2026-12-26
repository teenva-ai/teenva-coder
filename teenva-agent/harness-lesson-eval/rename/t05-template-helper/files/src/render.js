import { readFileSync } from 'node:fs';
import * as dates from './helpers/dates.js';
import * as text from './helpers/text.js';
import { period } from './helpers/period.js';

const helpers = { ...dates, ...text, period };

function argument(token, data) {
	return token.startsWith("'") ? token.slice(1, -1) : data[token];
}

export function renderText(source, data) {
	return source.replace(/\{\{\s*(.+?)\s*\}\}/g, (_, body) => {
		const [name, ...args] = body.split(/\s+/);
		if (args.length === 0) return String(data[name] ?? '');
		return helpers[name] ? helpers[name](...args.map(token => argument(token, data))) : '';
	});
}

export function renderFile(name, data) {
	return renderText(readFileSync(new URL(`../templates/${name}.tpl`, import.meta.url), 'utf8').trim(), data);
}
