function label(node) {
	if (node.replyCount === 0) {
		return node.id;
	}
	return `${node.id} (${node.replyCount} ${node.replyCount === 1 ? 'reply' : 'replies'})`;
}

/** The thread as text, with two spaces for each level. */
export function renderThread(nodes, depth = 0) {
	return nodes.flatMap(node => ['  '.repeat(depth) + label(node), ...renderThread(node.replies, depth + 1)]);
}
