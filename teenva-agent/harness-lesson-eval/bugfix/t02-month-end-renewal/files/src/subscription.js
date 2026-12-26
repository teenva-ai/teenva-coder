import { addMonths } from './calendar.js';
import { planOf } from './plans.js';

export function createSubscription(customer, plan, start) {
	return { customer, plan, start, renewals: 0, nextDate: addMonths(start, planOf(plan).months) };
}

/** The subscription after the payment on `nextDate`. */
export function renew(sub) {
	return {
		...sub,
		renewals: sub.renewals + 1,
		nextDate: addMonths(sub.nextDate, planOf(sub.plan).months),
	};
}

/** Starts a paused subscription again. The billing day follows the new start. */
export function resume(sub, date) {
	return createSubscription(sub.customer, sub.plan, date);
}
