import { getPage } from './feed.js';

/** Reads up to `maxPages` pages and returns the post ids page by page. */
export function readPages(store, limit, maxPages = 20) {
	const pages = [];
	let cursor;
	do {
		const page = getPage(store, { limit, cursor });
		pages.push(page.posts.map(post => post.id));
		cursor = page.next;
	} while (cursor && pages.length < maxPages);
	return pages;
}
