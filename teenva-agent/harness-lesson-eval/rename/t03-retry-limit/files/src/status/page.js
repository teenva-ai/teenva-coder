export function statusPage(config) {
	return [`API: ${config.baseUrl}`, `Retries: ${config.maxRetries}`, `Batch: ${config.batchSize}`].join('\n');
}
