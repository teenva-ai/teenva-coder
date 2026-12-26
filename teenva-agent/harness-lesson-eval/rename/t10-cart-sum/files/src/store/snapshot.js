import { createStore } from './store.js';

export function toSnapshot(store) {
	return JSON.stringify({ version: 1, cart: store.state.cart, wishlist: store.state.wishlist, cartTotal: store.get('cartTotal') });
}

export function fromSnapshot(text) {
	const { cart, wishlist, cartTotal } = JSON.parse(text);
	const store = createStore({ cart, wishlist });
	return { store, outdated: store.get('cartTotal') !== cartTotal };
}
