export function footer(settings) {
	const { name, defaultCurrency: shown = 'unknown' } = settings;
	return `${name}, prices in ${shown}`;
}
