/** All places where `term` occurs in `text`, ignoring case. */
export function findTerm(text, term) {
	const ranges = [];
	const haystack = text.toLowerCase();
	const needle = term.toLowerCase();
	let start = needle ? haystack.indexOf(needle) : -1;
	while (start !== -1) {
		ranges.push({ start, end: start + needle.length });
		start = haystack.indexOf(needle, start + 1);
	}
	return ranges;
}

/** Joins ranges that overlap or touch, so that every place is marked once. */
export function joinRanges(ranges) {
	const joined = [];
	for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
		const last = joined.at(-1);
		if (last && range.start <= last.end) {
			last.end = Math.max(last.end, range.end);
		} else {
			joined.push({ ...range });
		}
	}
	return joined;
}
