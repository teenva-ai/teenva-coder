import { dayIndex, toMinutes } from './time.js';

/** The target temperature. An entry stays active until the next one, and the schedule repeats every week. */
export function targetAt(schedule, day, clock) {
	const now = toMinutes(clock);
	const index = dayIndex(day);
	const entry = schedule[index].findLast(item => item.minutes <= now) ?? schedule[(index + 6) % 7].at(-1);
	return entry?.target;
}
