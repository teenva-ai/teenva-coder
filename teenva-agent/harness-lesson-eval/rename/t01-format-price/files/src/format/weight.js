export function formatWeight(grams) {
	return grams >= 1000 ? `${(grams / 1000).toFixed(1)} kg` : `${grams} g`;
}
