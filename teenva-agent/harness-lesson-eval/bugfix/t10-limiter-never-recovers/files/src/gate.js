/** Wraps a handler so that calls over the limit get status 429. */
export function withLimit(limiter, handler) {
	return (request, now) => {
		const result = limiter.check(request.client, now);
		if (!result.allowed) {
			return { status: 429, headers: { 'retry-after': String(Math.ceil(result.retryAfterMs / 1000)) } };
		}
		const response = handler(request);
		return { ...response, headers: { ...response.headers, 'x-remaining': String(result.remaining) } };
	};
}
