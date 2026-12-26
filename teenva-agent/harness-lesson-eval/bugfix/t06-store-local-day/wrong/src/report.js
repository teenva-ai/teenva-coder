import { dayOf, daysBetween } from './days.js';
import { salesInPeriod } from './filter.js';

/**
 * One row per day with the total in cents. Days are the opening days of the store,
 * so they follow the clock on its wall (`utcOffsetMinutes` is minutes ahead of UTC).
 */
export function dailyReport(store, sales, from, to) {
	const totals = new Map(daysBetween(from, to).map(day => [day, 0]));
	for (const sale of salesInPeriod(sales, store, from, to)) {
		const day = dayOf(Date.parse(sale.time) + store.utcOffsetMinutes * 60_000);
		totals.set(day, (totals.get(day) ?? 0) + sale.amount);
	}
	return [...totals].map(([day, total]) => ({ day, total }));
}
