import { mapGetters } from '../store/map-getters.js';

export function cartBadge(store) {
	const { cartCount: count, cartTotal: total } = mapGetters(store, ['cartCount', 'cartTotal']);
	return `${count} / ${total}`;
}
