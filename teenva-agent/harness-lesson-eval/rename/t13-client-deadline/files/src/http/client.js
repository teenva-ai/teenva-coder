const DEFAULTS = { timeout: 1000, attempts: 1, headers: {} };

export function createClient(options = {}) {
	for (const key of Object.keys(options)) {
		if (!(key in DEFAULTS)) throw new TypeError(`unknown option: ${key}`);
	}
	const { timeout, attempts, headers } = { ...DEFAULTS, ...options };
	return {
		describe: () => `${attempts}x within ${timeout}ms`,
		headers,
		perAttempt: () => Math.floor(timeout / attempts),
	};
}
