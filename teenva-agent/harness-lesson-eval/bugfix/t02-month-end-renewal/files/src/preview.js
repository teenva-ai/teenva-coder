import { planOf } from './plans.js';
import { renew } from './subscription.js';

/** The next `count` billing dates. */
export function upcoming(sub, count) {
	const dates = [];
	let current = sub;
	while (dates.length < count) {
		dates.push(current.nextDate);
		current = renew(current);
	}
	return dates;
}

export function yearlyCost(sub) {
	const plan = planOf(sub.plan);
	return (12 / plan.months) * plan.price;
}
