export async function campaignOf(url) {
	const { parseQuery: read } = await import('../url/parsers.js');
	return read(url).utm_campaign ?? 'none';
}
