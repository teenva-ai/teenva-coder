export function rejectDuplicates(coupons) {
	const codes = new Set(coupons.map(coupon => coupon.code));
	if (codes.size !== coupons.length) {
		throw new Error('each coupon can be used once');
	}
}
