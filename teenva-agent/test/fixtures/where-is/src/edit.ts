export function uniqueMatchCount(haystack: string, needle: string) {
	return haystack.split(needle).length - 1;
}
