import { parseQuery } from './query.js';
import { splitUrl } from './url.js';

function matchPath(pattern, path) {
	const names = pattern.split('/');
	const parts = path.split('/');
	if (names.length !== parts.length) {
		return undefined;
	}
	const params = {};
	for (const [index, name] of names.entries()) {
		if (name.startsWith(':')) {
			params[name.slice(1)] = decodeURIComponent(parts[index]);
		} else if (name !== decodeURIComponent(parts[index])) {
			return undefined;
		}
	}
	return params;
}

/** Finds the first route for a url. Routes are `{ name, pattern }`. */
export function matchRoute(routes, url) {
	const { path, search } = splitUrl(url);
	for (const route of routes) {
		const params = matchPath(route.pattern, path);
		if (params) {
			return { name: route.name, params, query: parseQuery(search) };
		}
	}
	return undefined;
}
