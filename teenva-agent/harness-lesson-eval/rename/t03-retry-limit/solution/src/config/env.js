const PREFIX = 'APP_';
const RENAMED = { maxRetries: 'retryLimit' };

function toKey(name) {
	return name.slice(PREFIX.length).toLowerCase().replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

export function fromEnv(env) {
	const values = {};
	for (const [name, raw] of Object.entries(env)) {
		if (!name.startsWith(PREFIX)) continue;
		const key = toKey(name);
		values[RENAMED[key] ?? key] = /^\d+$/.test(raw) ? Number(raw) : raw;
	}
	return values;
}
