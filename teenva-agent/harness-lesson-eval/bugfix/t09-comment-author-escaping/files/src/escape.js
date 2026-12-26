const entities = [
	['<', '&lt;'],
	['>', '&gt;'],
	['"', '&quot;'],
	['&', '&amp;'],
];

export function escapeHtml(value) {
	return entities.reduce((text, [char, entity]) => text.replaceAll(char, entity), String(value));
}
