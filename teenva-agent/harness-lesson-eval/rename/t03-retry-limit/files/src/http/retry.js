export function withRetry(config, call) {
	const { maxRetries: limit } = config;
	let error;
	for (let attempt = 0; attempt <= limit; attempt++) {
		try {
			return call(attempt);
		} catch (caught) {
			error = caught;
		}
	}
	throw error;
}
