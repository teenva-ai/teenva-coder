export function createStore(posts = []) {
	const items = [...posts];
	return {
		add(post) {
			items.push(post);
		},
		remove(id) {
			const index = items.findIndex(post => post.id === id);
			if (index >= 0) {
				items.splice(index, 1);
			}
		},
		/** All posts, newest first. */
		newestFirst() {
			return [...items].sort((a, b) => b.time - a.time || (a.id < b.id ? -1 : 1));
		},
	};
}
