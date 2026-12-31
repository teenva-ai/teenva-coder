/**
 * Retrieval evaluation metrics for the code index.
 */

import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { workspaceIndexDir } from '../workspace-state.ts';

export interface RankedHit {
	path: string;
	symbol?: string;
}

export interface JudgedQuery {
	query: string;
	/** Expected file path (workspace-relative). */
	path: string;
	/** Optional expected symbol name. */
	symbol?: string;
	/** Other files that also answer the question (other call sites, a twin implementation). Used by file-level scoring. */
	alsoPaths?: readonly string[];
	/** Query class label (identifier, path, error, usage, concept) for per-class tables. */
	queryClass?: string;
}

/** File-level match: the hit is in the expected file or in one of `alsoPaths`. The symbol is ignored. */
export function hitMatchesFile(hit: RankedHit, expected: JudgedQuery): boolean {
	return hit.path === expected.path || (expected.alsoPaths?.includes(hit.path) ?? false);
}

export interface RankedMetrics {
	count: number;
	recall1: number;
	recall3: number;
	recall5: number;
	recall10: number;
	mrr: number;
}

/** Recall@1/3/5/10 and MRR over ranked results, matching on file (default) or with a custom matcher. */
export function rankedMetrics(
	results: Array<{ expected: JudgedQuery; hits: RankedHit[] }>,
	matches: (hit: RankedHit, expected: JudgedQuery) => boolean = hitMatchesFile,
): RankedMetrics {
	const total = results.length;
	const recall = (k: number): number => {
		if (total === 0) {
			return 0;
		}
		return results.filter(row => row.hits.slice(0, k).some(hit => matches(hit, row.expected))).length / total;
	};
	let reciprocal = 0;
	for (const row of results) {
		const index = row.hits.findIndex(hit => matches(hit, row.expected));
		reciprocal += index >= 0 ? 1 / (index + 1) : 0;
	}
	return {
		count: total,
		recall1: recall(1),
		recall3: recall(3),
		recall5: recall(5),
		recall10: recall(10),
		mrr: total === 0 ? 0 : reciprocal / total,
	};
}

export function hitMatches(hit: RankedHit, expected: JudgedQuery): boolean {
	if (hit.path !== expected.path) {
		return false;
	}
	if (!expected.symbol) {
		return true;
	}
	return (hit.symbol || '') === expected.symbol;
}

/** Recall@K: fraction of queries with a relevant hit in the top K. */
export function recallAtK(results: Array<{ expected: JudgedQuery; hits: RankedHit[] }>, k: number): number {
	if (results.length === 0) {
		return 0;
	}
	let hits = 0;
	for (const row of results) {
		const top = row.hits.slice(0, k);
		if (top.some(hit => hitMatches(hit, row.expected))) {
			hits++;
		}
	}
	return hits / results.length;
}

/** Mean Reciprocal Rank over queries (0 when no relevant hit). */
export function meanReciprocalRank(results: Array<{ expected: JudgedQuery; hits: RankedHit[] }>): number {
	if (results.length === 0) {
		return 0;
	}
	let sum = 0;
	for (const row of results) {
		const index = row.hits.findIndex(hit => hitMatches(hit, row.expected));
		sum += index >= 0 ? 1 / (index + 1) : 0;
	}
	return sum / results.length;
}

export function formatScore(value: number, total: number): string {
	const hits = Math.round(value * total);
	return `${hits}/${total} (${(value * 100).toFixed(1)}%)`;
}

export interface RetrievalLatencySample {
	latencyMs: number;
	hitCount: number;
	fileCount: number;
	source: string;
	note?: string;
	/** Backend steps this retrieval used (rerank, merge): `{ rerank: { used, ms, outcome }, augment: {...} }`. Absent for local-only samples. */
	remote?: Record<string, unknown>;
}

/** Append one retrieval latency sample under the workspace index folder. */
export async function recordRetrievalLatency(
	workspaceRoot: string,
	sample: RetrievalLatencySample,
): Promise<void> {
	if (!Number.isFinite(sample.latencyMs) || sample.latencyMs < 0) {
		return;
	}
	const file = path.join(workspaceIndexDir(workspaceRoot), 'retrieval.jsonl');
	const line = JSON.stringify({
		ts: new Date().toISOString(),
		latencyMs: Math.round(sample.latencyMs),
		hitCount: sample.hitCount,
		fileCount: sample.fileCount,
		source: sample.source.slice(0, 32),
		note: (sample.note || '').slice(0, 160),
		...(sample.remote ? { remote: sample.remote } : {}),
	});
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await appendFile(file, `${line}\n`, 'utf8');
	} catch {
		// Idle metrics must not break search.
	}
}

/** Mean / p50 / p95 for a list of latency samples (milliseconds). */
export function summarizeLatencies(samples: readonly number[]): {
	count: number;
	meanMs: number;
	p50Ms: number;
	p95Ms: number;
} {
	if (samples.length === 0) {
		return { count: 0, meanMs: 0, p50Ms: 0, p95Ms: 0 };
	}
	const sorted = [...samples].filter(value => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
	if (sorted.length === 0) {
		return { count: 0, meanMs: 0, p50Ms: 0, p95Ms: 0 };
	}
	const meanMs = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
	return {
		count: sorted.length,
		meanMs,
		p50Ms: percentile(sorted, 0.5),
		p95Ms: percentile(sorted, 0.95),
	};
}

export interface RetrievalLogSummary {
	count: number;
	meanHits: number;
	/** Share of retrievals that returned nothing. */
	emptyRate: number;
	latency: ReturnType<typeof summarizeLatencies>;
	/** Same numbers per `source` tag (for example `local`, `remote`). Lets a with/without-backend run be compared from the log alone. */
	bySource: Record<string, { count: number; meanHits: number; emptyRate: number; p50Ms: number; p95Ms: number }>;
}

/** Summarise the text of the retrieval latency log. Bad lines are skipped; unknown fields are ignored. */
export function summarizeRetrievalLog(text: string): RetrievalLogSummary {
	const rows: Array<{ latencyMs: number; hitCount: number; source: string }> = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) {
			continue;
		}
		try {
			const row = JSON.parse(line) as Record<string, unknown>;
			if (typeof row.latencyMs === 'number' && Number.isFinite(row.latencyMs)) {
				rows.push({
					latencyMs: row.latencyMs,
					hitCount: typeof row.hitCount === 'number' ? row.hitCount : 0,
					source: typeof row.source === 'string' && row.source ? row.source : 'unknown',
				});
			}
		} catch {
			// A torn line from a crash mid-write.
		}
	}
	const stats = (group: typeof rows) => {
		const latency = summarizeLatencies(group.map(row => row.latencyMs));
		return {
			count: group.length,
			meanHits: group.length ? group.reduce((sum, row) => sum + row.hitCount, 0) / group.length : 0,
			emptyRate: group.length ? group.filter(row => row.hitCount === 0).length / group.length : 0,
			latency,
		};
	};
	const all = stats(rows);
	const bySource: RetrievalLogSummary['bySource'] = {};
	for (const source of [...new Set(rows.map(row => row.source))].sort()) {
		const group = stats(rows.filter(row => row.source === source));
		bySource[source] = { count: group.count, meanHits: group.meanHits, emptyRate: group.emptyRate, p50Ms: group.latency.p50Ms, p95Ms: group.latency.p95Ms };
	}
	return { count: all.count, meanHits: all.meanHits, emptyRate: all.emptyRate, latency: all.latency, bySource };
}

function percentile(sorted: readonly number[], fraction: number): number {
	if (sorted.length === 1) {
		return sorted[0];
	}
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
	return sorted[index];
}
