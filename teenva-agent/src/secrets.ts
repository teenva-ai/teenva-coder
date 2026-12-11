const SECRET = /\b(api_key|secret|token|password)\b\s*[:=]\s*['"]?[^\s'"]+['"]?/gi;

export function redactSecrets(text: string): string {
	return text.replace(SECRET, (_match, key: string) => `${key}=[redacted]`);
}
