export function parsePath(url) {
	return url.split(/[?#]/)[0].split('/').filter(Boolean);
}

export function parseQuery(url) {
	const start = url.indexOf('?');
	if (start < 0) return {};
	return Object.fromEntries(new URLSearchParams(url.slice(start + 1).split('#')[0]));
}

export function parseHash(url) {
	const start = url.indexOf('#');
	return start < 0 ? '' : url.slice(start + 1);
}
