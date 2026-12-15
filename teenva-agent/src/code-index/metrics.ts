/**
 * Retrieval evaluation metrics for the code index.
 */

import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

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
}

/** Append one retrieval latency sample under `.teenva/index/retrieval.jsonl`. */
export async function recordRetrievalLatency(
	workspaceRoot: string,
	sample: RetrievalLatencySample,
): Promise<void> {
	if (!Number.isFinite(sample.latencyMs) || sample.latencyMs < 0) {
		return;
	}
	const file = path.join(workspaceRoot, '.teenva', 'index', 'retrieval.jsonl');
	const line = JSON.stringify({
		ts: new Date().toISOString(),
		latencyMs: Math.round(sample.latencyMs),
		hitCount: sample.hitCount,
		fileCount: sample.fileCount,
		source: sample.source.slice(0, 32),
		note: (sample.note || '').slice(0, 160),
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

function percentile(sorted: readonly number[], fraction: number): number {
	if (sorted.length === 1) {
		return sorted[0];
	}
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
	return sorted[index];
}
