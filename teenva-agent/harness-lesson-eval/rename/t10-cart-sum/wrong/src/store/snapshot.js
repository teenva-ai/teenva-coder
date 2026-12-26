import { createStore } from './store.js';

export function toSnapshot(store) {
	return JSON.stringify({ version: 1, cart: store.state.cart, wishlist: store.state.wishlist, cartSum: store.get('cartSum') });
}

export function fromSnapshot(text) {
	const { cart, wishlist, cartSum } = JSON.parse(text);
	const store = createStore({ cart, wishlist });
	return { store, outdated: store.get('cartSum') !== cartSum };
}
