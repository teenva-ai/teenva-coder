import { statusOf } from './status.js';
import { countError } from '../monitoring/metrics.js';

export function handle(metrics, action) {
	try {
		return { status: 200, body: action() };
	} catch (error) {
		countError(metrics, error);
		return { status: statusOf(error), body: { code: error.code ?? 'E_UNKNOWN', message: error.message } };
	}
}
