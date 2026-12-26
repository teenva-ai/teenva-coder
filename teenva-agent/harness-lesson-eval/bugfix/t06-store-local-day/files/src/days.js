const DAY = 24 * 60 * 60 * 1000;

/** The calendar day of a timestamp, as YYYY-MM-DD. */
export function dayOf(time) {
	return new Date(time).toISOString().slice(0, 10);
}

/** All days from `from` to `to`, both included. */
export function daysBetween(from, to) {
	const days = [];
	for (let time = Date.parse(from); time <= Date.parse(to); time += DAY) {
		days.push(dayOf(time));
	}
	return days;
}
