const pad = value => String(value).padStart(2, '0');

export function parseDate(iso) {
	const [year, month, day] = iso.split('-').map(Number);
	return { year, month, day };
}

export function formatDate(year, month, day) {
	return `${year}-${pad(month)}-${pad(day)}`;
}

export function daysInMonth(year, month) {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(iso, days) {
	const { year, month, day } = parseDate(iso);
	const date = new Date(Date.UTC(year, month - 1, day + days));
	return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function addMonths(iso, months) {
	const { year, month, day } = parseDate(iso);
	const first = new Date(Date.UTC(year, month - 1 + months, 1));
	const newYear = first.getUTCFullYear();
	const newMonth = first.getUTCMonth() + 1;
	return formatDate(newYear, newMonth, Math.min(day, daysInMonth(newYear, newMonth)));
}
