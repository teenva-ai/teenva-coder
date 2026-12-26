import { summarizeAll } from '../orders/summary.js';
import { toCsv } from '../util/csv.js';

const COLUMNS = 'customer orders total'.split(' ').map(key => ({ key, title: key.toUpperCase() }));

export function exportSummaries(orders) {
	return toCsv(COLUMNS, summarizeAll(orders));
}
