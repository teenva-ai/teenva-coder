const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parts(iso) {
	const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
	return { year, month, day };
}

export function shortDate(iso) {
	const { month, day } = parts(iso);
	return `${day}/${month}`;
}

export function longDate(iso) {
	const { year, month, day } = parts(iso);
	return `${day} ${MONTHS[month - 1]} ${year}`;
}

export function shortDateTime(iso) {
	return `${shortDate(iso)} ${iso.slice(11, 16)}`;
}
