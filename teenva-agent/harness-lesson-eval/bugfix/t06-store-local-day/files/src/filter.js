import { dayOf } from './days.js';

/** The sales of one store in a period of whole days, both included. */
export function salesInPeriod(sales, store, from, to) {
	return sales.filter(sale => {
		const day = dayOf(sale.time);
		return sale.storeId === store.id && day >= from && day <= to;
	});
}
