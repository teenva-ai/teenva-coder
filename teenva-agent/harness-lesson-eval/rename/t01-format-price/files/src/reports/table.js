import { readFileSync } from 'node:fs';
import * as formatters from '../format/index.js';

const columns = JSON.parse(readFileSync(new URL('./columns.json', import.meta.url), 'utf8'));

function cell(column, row) {
	const format = formatters[column.format];
	return format ? format(row[column.field]) : String(row[column.field]);
}

export function renderReport(name, rows) {
	return rows.map(row => columns[name].map(column => cell(column, row)).join(' | ')).join('\n');
}
