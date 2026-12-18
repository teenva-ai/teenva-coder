/**
 * Fire-and-forget upload of context usage to the backend: `POST /agent-tools/code-index/usage` with
 * `{ query_id, hits_total, read, edited, cited }`. The backend gives each code-index query a `query_id`; this tells
 * it which of the returned files the agent later read, edited or cited, so it can tune retrieval.
 *
 * Off unless `TEENVA_CONTEXT_USAGE_REPORT=1`. Never throws and never waits for the caller.
 */

import { remoteJson, type RemoteClient } from '../remote.ts';
import { contextUsageReportEnabled, type ContextUsageUsage } from './context-usage.ts';

const MAX_PATHS = 100;
const MAX_REPORTS = 20;
const TIMEOUT_MS = 3_000;

/**
 * Send one usage body per query. Returns a promise that always resolves (to the number of accepted reports) so a test
 * can await it; production callers ignore it. Reports without a `query_id` are skipped.
 */
export function reportContextUsage(
	remote: RemoteClient | undefined,
	reports: readonly ContextUsageUsage[],
	env: Record<string, string | undefined> = process.env,
): Promise<number> {
	if (!remote || !contextUsageReportEnabled(env)) {
		return Promise.resolve(0);
	}
	const sendable = reports.filter(report => report.query_id).slice(0, MAX_REPORTS);
	return Promise.all(sendable.map(async report => {
		try {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
			try {
				const baseFetch = remote.fetchImpl ?? fetch;
				const response = await remoteJson({ ...remote, fetchImpl: (url, init) => baseFetch(url, { ...init, signal: controller.signal }) }, '/agent-tools/code-index/usage', {
					query_id: report.query_id,
					hits_total: report.hits_total,
					read: report.read.slice(0, MAX_PATHS),
					edited: report.edited.slice(0, MAX_PATHS),
					cited: report.cited.slice(0, MAX_PATHS),
				});
				return response.status >= 200 && response.status < 300 ? 1 : 0;
			} finally {
				clearTimeout(timer);
			}
		} catch {
			return 0;
		}
	})).then(counts => counts.reduce<number>((sum, value) => sum + value, 0));
}
