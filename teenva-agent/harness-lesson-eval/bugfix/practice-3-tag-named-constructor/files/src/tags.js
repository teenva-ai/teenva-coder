import { combineCounts } from './combine.js';
import { countTags } from './count.js';

/** The most used tags of all sites as [tag, count] pairs. Equal counts are in alphabetical order. */
export function topTags(sites, limit = 10) {
	const counts = combineCounts(sites.map(countTags));
	return Object.entries(counts)
		.sort(([tagA, a], [tagB, b]) => b - a || (tagA < tagB ? -1 : 1))
		.slice(0, limit);
}
