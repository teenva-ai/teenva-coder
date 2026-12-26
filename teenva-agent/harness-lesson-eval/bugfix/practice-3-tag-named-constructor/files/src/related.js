/** The other tags of all articles that have the given tag, in alphabetical order. */
export function relatedTags(articles, tag) {
	const related = new Set();
	for (const article of articles) {
		if (article.tags.includes(tag)) {
			article.tags.filter(name => name !== tag).forEach(name => related.add(name));
		}
	}
	return [...related].sort();
}
