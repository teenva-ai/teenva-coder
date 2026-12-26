export function formatCents(cents) {
	const sign = cents < 0 ? '-' : '';
	const abs = Math.abs(cents);
	return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function sum(values) {
	return values.reduce((total, value) => total + value, 0);
}
