const FACTS = { Country: 'country', Currency: 'currency' };

export function facts(settings) {
	return Object.entries(FACTS).map(([title, key]) => `${title}: ${settings[key] ?? '-'}`);
}
