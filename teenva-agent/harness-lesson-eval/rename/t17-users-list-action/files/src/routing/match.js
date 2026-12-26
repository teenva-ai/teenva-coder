export function match(routes, url) {
	for (const route of routes) {
		const wanted = route.path.split('/');
		const given = url.split('/');
		if (wanted.length !== given.length) continue;
		if (!wanted.every((part, i) => part.startsWith(':') || part === given[i])) continue;
		const params = {};
		wanted.forEach((part, i) => {
			if (part.startsWith(':')) params[part.slice(1)] = given[i];
		});
		return { ...route, params };
	}
	return null;
}
