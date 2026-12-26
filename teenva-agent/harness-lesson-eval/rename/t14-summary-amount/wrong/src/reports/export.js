import { summarizeAll } from '../orders/summary.js';
import { toCsv } from '../util/csv.js';

const COLUMNS = [
	{ key: 'customer', title: 'CUSTOMER' },
	{ key: 'orders', title: 'ORDERS' },
	{ key: 'amount', title: 'TOTAL' },
];

export function exportSummaries(orders) {
	return toCsv(COLUMNS, summarizeAll(orders));
}
