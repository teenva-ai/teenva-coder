export function createNode(comment) {
	return { id: comment.id, text: comment.text ?? '', parent: null, replies: [], replyCount: 0 };
}

/** Puts `node` under `parent`. `replyCount` is the number of comments below a comment, at any depth. */
export function attach(parent, node) {
	node.parent = parent;
	parent.replies.push(node);
	for (let current = parent; current; current = current.parent) {
		current.replyCount += 1 + node.replyCount;
	}
}
