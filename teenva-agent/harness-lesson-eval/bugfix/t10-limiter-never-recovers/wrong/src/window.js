/** Removes the times that no longer count at `now` from a sorted list of call times. */
export function dropExpired(times, now, windowMs) {
	while (times.length > 0 && now - times[0] >= windowMs) {
		times.shift();
	}
}

/** How long to wait until the oldest call in the window stops counting. */
export function waitTime(times, now, windowMs) {
	return times.length === 0 ? 0 : times[0] + windowMs - now;
}
