/** Splits the address of a request into its path and its query text. */
export function splitUrl(url) {
	const text = decodeURIComponent(url.split('#')[0]);
	const mark = text.indexOf('?');
	return mark === -1 ? { path: text, search: '' } : { path: text.slice(0, mark), search: text.slice(mark + 1) };
}
