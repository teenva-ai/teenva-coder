import { readFileSync } from 'node:fs';

const messages = JSON.parse(readFileSync(new URL('./messages.json', import.meta.url), 'utf8'));

export function messageFor(error) {
	return messages[error.name] ?? 'Something went wrong.';
}
