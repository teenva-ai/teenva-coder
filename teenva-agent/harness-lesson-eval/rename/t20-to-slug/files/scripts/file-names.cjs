async function fileNames(titles) {
	const text = await import('../packages/text/src/index.js');
	return titles.map(title => `${text['slugify'](title)}.html`);
}

module.exports = { fileNames };
