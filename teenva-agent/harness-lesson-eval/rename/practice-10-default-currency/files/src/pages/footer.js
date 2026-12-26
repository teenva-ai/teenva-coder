export function footer(settings) {
	const { name, currency: shown = 'unknown' } = settings;
	return `${name}, prices in ${shown}`;
}
