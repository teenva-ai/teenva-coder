import { formatPrice as money, formatDate } from '../format/index.js';

export function receiptText(order) {
	return [`Order ${order.id} from ${formatDate(order.placedAt)}`, `Paid: ${money(order.total)}`].join('\n');
}
