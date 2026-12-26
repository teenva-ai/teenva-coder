import { readFileSync } from 'node:fs';

const rules = JSON.parse(readFileSync(new URL('../../monitoring/alerts.json', import.meta.url), 'utf8'));

export function activeAlerts(metrics) {
	return rules.filter(rule => (metrics.get(rule.metric) ?? 0) > rule.above).map(rule => rule.message);
}
