import { withLimit } from './gate.js';
import { createLimiter } from './limiter.js';

export function createApi(options = { limit: 3, windowMs: 60_000 }) {
	const limiter = createLimiter(options);
	return withLimit(limiter, request => ({ status: 200, body: `hello ${request.client}` }));
}
