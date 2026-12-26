export function shippingCost(store) {
	return store.get('cartTotal') >= 50 ? 0 : 5;
}
