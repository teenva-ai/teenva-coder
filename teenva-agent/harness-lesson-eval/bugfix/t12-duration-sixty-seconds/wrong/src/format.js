import { splitSeconds } from './split.js';

/**
 * A duration such as `1h 5m 0s`, `5m 0s` or `42s`. The seconds are rounded to `digits` decimals,
 * so with 1 digit it is `42.4s`.
 */
export function formatDuration(total, digits = 0) {
	let { hours, minutes, seconds } = splitSeconds(total);
	if (Number(seconds.toFixed(digits)) >= 60) {
		seconds = 0;
		minutes += 1;
	}
	const parts = [`${seconds.toFixed(digits)}s`];
	if (minutes > 0 || hours > 0) {
		parts.unshift(`${minutes}m`);
	}
	if (hours > 0) {
		parts.unshift(`${hours}h`);
	}
	return parts.join(' ');
}
