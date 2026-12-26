const TOTALS = { cart: 'cartTotal', wishlist: 'wishlistTotal' };

export function listFooter(store, list) {
	const total = store.get(TOTALS[list]) ?? 0;
	return total > 0 ? `Total: ${total}` : 'Nothing here yet';
}
