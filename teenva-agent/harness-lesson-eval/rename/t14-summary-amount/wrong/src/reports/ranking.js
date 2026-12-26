import { summarizeAll } from '../orders/summary.js';
import { pageOf } from '../paging/page.js';
import { sortBy } from '../util/sort.js';

export function ranking(orders, number = 1, size = 2) {
	const { rows, amount } = pageOf(summarizeAll(orders).sort(sortBy('amount', { descending: true })), number, size);
	return { names: rows.map(row => row.customer), footer: `${rows.length} of ${amount}` };
}
