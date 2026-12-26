import * as dates from './dates.js';

export function period(name, from, to) {
	const format = dates[name] ?? String;
	return `${format(from)} - ${format(to)}`;
}
