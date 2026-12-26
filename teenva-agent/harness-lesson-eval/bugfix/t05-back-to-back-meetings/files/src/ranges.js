export function overlaps(a, b) {
	return a.start <= b.end && b.start <= a.end;
}

export function findOverlap(ranges, wanted) {
	return ranges.find(range => overlaps(range, wanted));
}
