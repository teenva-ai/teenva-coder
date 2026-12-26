import { topTags } from './tags.js';

/** Tags with a size from 1 to 5 for a tag cloud, in alphabetical order. */
export function tagCloud(sites) {
	const tags = topTags(sites, 50);
	const largest = tags.length > 0 ? tags[0][1] : 1;
	return tags
		.map(([tag, count]) => ({ tag, size: Math.max(1, Math.round((5 * count) / largest)) }))
		.sort((a, b) => (a.tag < b.tag ? -1 : 1));
}
