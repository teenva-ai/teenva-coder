import { parsePath, readQuery } from '../url/parsers.js';

export function createRouter(routes) {
	return url => {
		const [first = 'home', ...rest] = parsePath(url);
		const route = routes[first];
		return route ? route({ params: rest, query: readQuery(url) }) : null;
	};
}
