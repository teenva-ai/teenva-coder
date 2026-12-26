module.exports = async function preview(text) {
	const { renderBadge } = await import('../src/components/index.js');
	return `<body>${renderBadge(text)}</body>`;
};
