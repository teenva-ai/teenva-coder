export function statusPage(config) {
	return [`API: ${config.baseUrl}`, `Retries: ${config.retryLimit}`, `Batch: ${config.batchSize}`].join('\n');
}
