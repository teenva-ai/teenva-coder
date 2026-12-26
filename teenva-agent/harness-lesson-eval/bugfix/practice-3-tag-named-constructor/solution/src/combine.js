/** Adds up the counts of several sites. */
export function combineCounts(parts) {
	const total = Object.create(null);
	for (const part of parts) {
		for (const [tag, count] of Object.entries(part)) {
			total[tag] = (total[tag] ?? 0) + count;
		}
	}
	return total;
}
