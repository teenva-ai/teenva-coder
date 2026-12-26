import { readFileSync } from 'node:fs';
import * as controllers from './controllers/index.js';
import { maxAge } from './http/cache.js';
import { match } from './routing/match.js';
import { parseRoutes } from './routing/parse.js';

const routes = parseRoutes(readFileSync(new URL('../config/routes.txt', import.meta.url), 'utf8'));

export function get(url) {
	const route = match(routes, url);
	const action = route && controllers[route.controller][route.action];
	if (!action) return { status: 404, body: '', maxAge: 0 };
	return { status: 200, body: action(route.params), maxAge: maxAge(route.controller, route.action) };
}
