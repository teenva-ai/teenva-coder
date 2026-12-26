function decode(text) {
	return decodeURIComponent(text).replace(/\+/g, ' ');
}

/** Reads query text. A name that is used more than once gives a list. */
export function parseQuery(search) {
	const query = {};
	for (const part of search.split('&').filter(Boolean)) {
		const [name, ...rest] = part.split('=');
		const key = decode(name);
		const value = decode(rest.join('='));
		query[key] = key in query ? [].concat(query[key], value) : value;
	}
	return query;
}

/** Writes query text in the form that browsers use. */
export function buildQuery(query) {
	return Object.entries(query)
		.flatMap(([name, value]) => [].concat(value).map(item => `${encodeURIComponent(name)}=${encodeURIComponent(item).replace(/%20/g, '+')}`))
		.join('&');
}
