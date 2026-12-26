import { inspectUrl } from '../url/inspect.js';

export function describeUrl(url) {
	return Object.entries(inspectUrl(url)).map(([part, value]) => `${part}=${JSON.stringify(value)}`).join(' ');
}
