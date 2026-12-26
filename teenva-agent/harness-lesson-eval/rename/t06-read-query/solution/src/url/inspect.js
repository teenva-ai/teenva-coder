import * as parsers from './parsers.js';

const PARTS = { path: parsers.parsePath, query: parsers.readQuery, hash: parsers.parseHash };

export function inspectUrl(url) {
	const result = {};
	for (const [part, parse] of Object.entries(PARTS)) {
		result[part] = parse(url);
	}
	return result;
}
