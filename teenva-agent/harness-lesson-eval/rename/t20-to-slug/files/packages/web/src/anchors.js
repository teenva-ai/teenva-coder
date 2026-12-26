export async function anchors(headings) {
	const { slugify: idFor, truncate } = await import('../../text/src/index.js');
	return headings.map(heading => `<h2 id="${idFor(heading)}">${truncate(heading, 20)}</h2>`);
}
