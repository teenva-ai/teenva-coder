import { applyCoupons } from './coupons.js';
import { rejectDuplicates } from './validate.js';

/** The amounts to pay for goods worth `subtotal` cents. */
export function checkout(subtotal, coupons = []) {
	rejectDuplicates(coupons);
	const { goods, shipping } = applyCoupons(subtotal, coupons);
	return { goods, shipping, total: goods + shipping, saved: subtotal - goods };
}
