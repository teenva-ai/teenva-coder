import { slugify } from '../../text/src/slug.js';

export function searchIndex(titles) {
	return Object.fromEntries(titles.map(title => [slugify(title), title]));
}
