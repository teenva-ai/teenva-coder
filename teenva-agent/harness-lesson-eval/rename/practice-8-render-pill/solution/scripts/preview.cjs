module.exports = async function preview(text) {
	const { renderPill } = await import('../src/components/index.js');
	return `<body>${renderPill(text)}</body>`;
};
