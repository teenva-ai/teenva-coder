import { SHIPPING_FEE } from './catalog.js';

const apply = {
	fixed: (order, coupon) => ({ ...order, goods: Math.max(0, order.goods - coupon.amount) }),
	percent: (order, coupon) => ({ ...order, goods: order.goods - Math.round((order.goods * coupon.percent) / 100) }),
	shipping: (order, coupon) => (order.goods >= coupon.minimum ? { ...order, shipping: 0 } : order),
};

export function applyCoupons(goods, coupons) {
	const order = { goods, shipping: SHIPPING_FEE };
	const sorted = [...coupons].sort((a, b) => a.type.localeCompare(b.type));
	return sorted.reduce((current, coupon) => apply[coupon.type](current, coupon), order);
}
