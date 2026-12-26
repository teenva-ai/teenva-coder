import { dropExpired, waitTime } from './window.js';

/** Allows each client `limit` calls in any period of `windowMs`. */
export function createLimiter({ limit, windowMs }) {
	const clients = new Map();
	return {
		check(client, now) {
			const times = clients.get(client) ?? [];
			clients.set(client, times);
			dropExpired(times, now, windowMs);
			if (times.length >= limit) {
				return { allowed: false, retryAfterMs: waitTime(times, now, windowMs) };
			}
			times.push(now);
			return { allowed: true, remaining: limit - times.length };
		},
		reset(client) {
			clients.delete(client);
		},
	};
}
