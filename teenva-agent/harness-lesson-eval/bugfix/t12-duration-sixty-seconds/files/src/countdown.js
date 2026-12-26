import { splitSeconds } from './split.js';

/** The clock of a rest timer, such as `1:05`. It never shows more time than is really left. */
export function formatCountdown(secondsLeft) {
	const { hours, minutes, seconds } = splitSeconds(Math.max(0, secondsLeft));
	return `${hours * 60 + minutes}:${String(Math.floor(seconds)).padStart(2, '0')}`;
}
