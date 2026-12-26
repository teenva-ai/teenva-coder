import { formatDuration } from './format.js';

/** Turns the times on the clock at the end of each lap into one line for each lap. */
export function lapLines(clockTimes) {
	return clockTimes.map((time, index) => {
		const previous = index === 0 ? 0 : clockTimes[index - 1];
		return `Lap ${index + 1}: ${formatDuration(time - previous, 1)}`;
	});
}

export function fastestLap(clockTimes) {
	const laps = clockTimes.map((time, index) => time - (clockTimes[index - 1] ?? 0));
	return laps.indexOf(Math.min(...laps)) + 1;
}
