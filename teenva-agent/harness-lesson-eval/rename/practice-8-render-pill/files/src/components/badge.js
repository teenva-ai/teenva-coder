export function renderBadge(text) {
	return `<span class="pill">${text}</span>`;
}

export function renderBadgeList(texts) {
	return texts.map(renderBadge).join(' ');
}
