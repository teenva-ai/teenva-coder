export function redactSecrets(text: string) {
	return text.replace(/token/g, '[redacted]');
}
