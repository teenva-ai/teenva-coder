import { dailyReport } from './report.js';

export function bestDay(store, sales, from, to) {
	const rows = dailyReport(store, sales, from, to);
	return rows.reduce((best, row) => (row.total > best.total ? row : best)).day;
}

export function toCsv(rows) {
	return ['day,total', ...rows.map(row => `${row.day},${(row.total / 100).toFixed(2)}`)].join('\n');
}
