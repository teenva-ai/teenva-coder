export function formatOrder({ id, count, total, currency }) {
	return `${count} x ${id}: ${total} ${currency}`;
}
