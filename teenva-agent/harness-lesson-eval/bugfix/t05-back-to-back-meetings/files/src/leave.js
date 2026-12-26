import { findOverlap } from './ranges.js';

/**
 * Asks for leave from the first to the last day off, as ISO dates.
 * Each day can be requested only once.
 */
export function requestLeave(requests, person, firstDay, lastDay) {
	const own = requests.filter(request => request.person === person);
	const clash = findOverlap(own, { start: firstDay, end: lastDay });
	if (clash) {
		return { ok: false, reason: `already off from ${clash.start} to ${clash.end}` };
	}
	requests.push({ person, start: firstDay, end: lastDay });
	return { ok: true };
}
