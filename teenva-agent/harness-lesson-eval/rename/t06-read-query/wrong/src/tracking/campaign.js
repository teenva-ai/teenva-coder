export async function campaignOf(url) {
	const { readQuery: read } = await import('../url/parsers.js');
	return read(url).utm_campaign ?? 'none';
}
