import { cartBadge } from './cart-badge.js';
import { listFooter } from './list-footer.js';

export function page(store) {
	return [cartBadge(store), ...['cart', 'wishlist'].map(list => `${list}: ${listFooter(store, list)}`)].join('\n');
}
