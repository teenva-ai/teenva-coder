export const KEYS = ['baseUrl', 'maxRetries', 'batchSize'];

export function onlyKnown(values) {
	return Object.fromEntries(Object.entries(values).filter(([key]) => KEYS.includes(key)));
}
