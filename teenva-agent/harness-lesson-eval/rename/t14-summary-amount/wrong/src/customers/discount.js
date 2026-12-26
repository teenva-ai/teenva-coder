import { summarize } from '../orders/summary.js';

export function discountFor(customer, orders) {
	const { amount: spent, orders: count } = summarize(customer, orders);
	if (spent >= 1000) return 10;
	return count >= 3 ? 5 : 0;
}
