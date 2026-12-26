import { escapeHtml } from './html.js';
import { findTerm, joinRanges } from './ranges.js';

/** The text as HTML with every search term in a `<mark>`. */
export function highlight(text, terms) {
	const ranges = joinRanges(terms.flatMap(term => findTerm(text, term)));
	let html = '';
	let position = 0;
	for (const { start, end } of ranges) {
		html += escapeHtml(text.slice(position, start));
		html += `<mark>${escapeHtml(text.slice(start, end))}</mark>`;
		position = end;
	}
	return html + escapeHtml(text.slice(position));
}
