import { requireLogin as loggedIn } from '../middleware/index.js';

export function upload(request) {
	return loggedIn(request) ?? { status: 200, body: 'uploaded' };
}
