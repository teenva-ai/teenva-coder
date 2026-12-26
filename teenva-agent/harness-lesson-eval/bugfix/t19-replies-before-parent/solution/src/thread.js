import { attach, createNode } from './node.js';

/**
 * Builds the tree of a discussion and returns the top-level comments.
 * A reply to a comment that no longer exists is shown at the top level.
 */
export function buildThread(comments) {
	const nodes = new Map();
	const roots = [];
	for (const comment of comments) {
		nodes.set(comment.id, createNode(comment));
	}
	for (const comment of comments) {
		const node = nodes.get(comment.id);
		const parent = nodes.get(comment.parentId);
		if (parent) {
			attach(parent, node);
		} else {
			roots.push(node);
		}
	}
	return roots;
}
