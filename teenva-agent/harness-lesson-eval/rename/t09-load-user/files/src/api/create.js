import { ApiClient } from './client.js';
import { cached } from './cached.js';

export function createClient(transport) {
	return cached(new ApiClient(transport));
}
