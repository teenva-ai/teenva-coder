import * as parsers from './parsers.js';

const PARTS = ['path', 'query', 'hash'];

export function inspectUrl(url) {
	const result = {};
	for (const part of PARTS) {
		const parse = parsers[`parse${part[0].toUpperCase()}${part.slice(1)}`];
		if (parse) result[part] = parse(url);
	}
	return result;
}
