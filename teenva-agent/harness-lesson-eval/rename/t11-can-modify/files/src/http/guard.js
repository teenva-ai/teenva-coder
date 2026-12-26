import { readFileSync } from 'node:fs';
import * as permissions from '../auth/permissions.js';

const routes = JSON.parse(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));

export function guard(user, route) {
	const needed = permissions[routes[route]];
	return user.permissions.includes(needed) ? 200 : 403;
}
