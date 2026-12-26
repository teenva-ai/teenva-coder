import { query } from '../index.js';

export function filtersFromUrl(url) {
	const { sort = 'name', tags = '' } = query(url);
	return { sort, tags: tags.split(',').filter(Boolean) };
}
