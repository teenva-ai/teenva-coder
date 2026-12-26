import { dayIndex, toMinutes } from './time.js';

/** The target temperature. An entry stays active until the next one, and the schedule repeats every week. */
export function targetAt(schedule, day, clock) {
	const now = toMinutes(clock);
	const entry = schedule[dayIndex(day)].findLast(item => item.minutes <= now);
	return entry?.target;
}
