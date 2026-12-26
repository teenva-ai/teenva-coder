import { dayOf } from './days.js';

/** The sales of one store in a period of whole days, both included. */
export function salesInPeriod(sales, store, from, to) {
	return sales.filter(sale => {
		const day = dayOf(Date.parse(sale.time) + store.utcOffsetMinutes * 60_000);
		return sale.storeId === store.id && day >= from && day <= to;
	});
}
