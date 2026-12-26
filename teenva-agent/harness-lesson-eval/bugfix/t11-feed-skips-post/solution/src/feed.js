import { decodeCursor, encodeCursor } from './cursor.js';

/**
 * One page of the feed, newest first. Pass `next` from the previous page as `cursor` to go on.
 * Posts can be added or removed while somebody is reading: the next page still goes on
 * where the previous one ended.
 */
export function getPage(store, { limit = 10, cursor } = {}) {
	let posts = store.newestFirst();
	if (cursor) {
		const { time, id } = decodeCursor(cursor);
		posts = posts.filter(post => post.time < time || (post.time === time && post.id > id));
	}
	const page = posts.slice(0, limit);
	const last = page.at(-1);
	return {
		posts: page,
		next: posts.length > limit ? encodeCursor({ time: last.time, id: last.id }) : null,
	};
}
