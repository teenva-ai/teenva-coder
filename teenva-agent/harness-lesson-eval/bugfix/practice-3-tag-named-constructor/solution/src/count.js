/** How often each tag is used in a list of articles. A tag counts once for each article. */
export function countTags(articles) {
	const counts = Object.create(null);
	for (const article of articles) {
		for (const tag of new Set(article.tags.map(name => name.trim().toLowerCase()))) {
			counts[tag] = (counts[tag] ?? 0) + 1;
		}
	}
	return counts;
}
