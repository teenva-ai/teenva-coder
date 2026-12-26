const entities = [
	['&', '&amp;'],
	['<', '&lt;'],
	['>', '&gt;'],
	['"', '&quot;'],
];

export function escapeHtml(value) {
	return entities.reduce((text, [char, entity]) => text.replaceAll(char, entity), String(value));
}
