/** The top-level comments with the most replies first. */
export function mostDiscussed(roots, count) {
	return [...roots].sort((a, b) => b.replyCount - a.replyCount).slice(0, count).map(node => node.id);
}
