import { highlight } from './highlight.js';

/** The titles that contain every word of the query, with the words marked. */
export function search(titles, query) {
	const terms = query.split(/\s+/).filter(Boolean);
	return titles
		.filter(title => terms.every(term => title.toLowerCase().includes(term.toLowerCase())))
		.map(title => highlight(title, terms));
}
