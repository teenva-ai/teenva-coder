import { dayIndex, days, toMinutes } from './time.js';

/** Creates a week from lists such as `{ mon: [['07:00', 20]] }`. The entries of a day are kept in order of time. */
export function createSchedule(week) {
	const schedule = days.map(() => []);
	for (const [day, entries] of Object.entries(week)) {
		schedule[dayIndex(day)] = entries
			.map(([time, target]) => ({ minutes: toMinutes(time), target }))
			.sort((a, b) => a.minutes - b.minutes);
	}
	return schedule;
}
