export function formatOrder({ id, count, total, defaultCurrency }) {
	return `${count} x ${id}: ${total} ${defaultCurrency}`;
}
