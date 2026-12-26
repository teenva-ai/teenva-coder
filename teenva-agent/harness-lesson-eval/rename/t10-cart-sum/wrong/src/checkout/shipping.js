export function shippingCost(store) {
	return store.get('cartSum') >= 50 ? 0 : 5;
}
