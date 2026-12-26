export function renderPill(text) {
	return `<span class="pill">${text}</span>`;
}

export function renderBadgeList(texts) {
	return texts.map(renderPill).join(' ');
}
