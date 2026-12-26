import { summarize } from '../orders/summary.js';

const TEXT = 'Dear {customer}, your {orders} orders are worth {amount} EUR.';

export function letter(customer, orders) {
	const values = summarize(customer, orders);
	return TEXT.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
}
