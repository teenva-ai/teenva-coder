import { mapGetters } from '../store/map-getters.js';

export function cartBadge(store) {
	const { cartCount: count, cartSum: total } = mapGetters(store, ['cartCount', 'cartSum']);
	return `${count} / ${total}`;
}
