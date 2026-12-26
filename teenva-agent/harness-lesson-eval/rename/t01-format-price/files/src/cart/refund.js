import * as format from '../format/index.js';

export function refundText(cents) {
	return `We send back ${format.formatPrice(cents)}`;
}
