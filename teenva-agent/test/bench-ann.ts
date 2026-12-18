/**
 * Manual benchmark for the local ANN (not a test; the glob `test/*.test.ts` does not pick it up).
 *   node --experimental-strip-types test/bench-ann.ts [rows] [dims]
 * Prints build time, query latency and recall@10 against exact brute force for clustered and uniform data.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VectorStore } from '../src/code-index/vector-store.ts';

const ROWS = Number(process.argv[2] || 20_000);
const DIMS = Number(process.argv[3] || 512);
const QUERIES = 100;

function rng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function gauss(random: () => number): number {
	return Math.sqrt(-2 * Math.log(random() || 1e-12)) * Math.cos(2 * Math.PI * random());
}

function unitGauss(random: () => number, dims: number): number[] {
	const out = Array.from({ length: dims }, () => gauss(random));
	const norm = Math.hypot(...out);
	return out.map(value => value / norm);
}

function mix(center: number[], random: () => number, tau: number): number[] {
	const noise = unitGauss(random, center.length);
	const out = center.map((value, index) => value + tau * noise[index]);
	const norm = Math.hypot(...out);
	return out.map(value => value / norm);
}

function dot(left: number[], right: number[]): number {
	let sum = 0;
	for (let index = 0; index < left.length; index++) {
		sum += left[index] * right[index];
	}
	return sum;
}

async function run(kind: 'clustered' | 'uniform', label: string, options: { ivfMinRows?: number }): Promise<void> {
	const random = rng(kind === 'clustered' ? 1 : 2);
	const centers = Array.from({ length: 200 }, () => unitGauss(random, DIMS));
	const vectors: number[][] = [];
	for (let index = 0; index < ROWS; index++) {
		vectors.push(kind === 'clustered' ? mix(centers[index % centers.length], random, 1.0) : unitGauss(random, DIMS));
	}
	const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-bench-'));
	try {
		const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench', options);
		let started = Date.now();
		const batch = 2_000;
		for (let offset = 0; offset < ROWS; offset += batch) {
			store.upsertRecords(vectors.slice(offset, offset + batch).map((vector, index) => ({
				path: `src/f${Math.floor((offset + index) / 5)}.ts`,
				symbol: `s${offset + index}`,
				startLine: (offset + index) % 5,
				text: `chunk ${offset + index}`,
				contentHash: 'h',
				vector,
			})));
		}
		const insertMs = Date.now() - started;
		const queries = Array.from({ length: QUERIES }, () => kind === 'clustered'
			? mix(centers[Math.floor(random() * centers.length)], random, 1.0)
			: mix(vectors[Math.floor(random() * ROWS)], random, 0.3));

		// Exact truth (float dot over every vector, in memory).
		const truth = queries.map(query => vectors
			.map((vector, index) => ({ index, score: dot(query, vector) }))
			.sort((a, b) => b.score - a.score)
			.slice(0, 10)
			// The store drops cosines <= 0.15 on every path, so the truth set honours the same floor.
			.filter(item => item.score > 0.15)
			.map(item => `s${item.index}`));

		started = Date.now();
		store.query(queries[0], 10);
		const coldMs = Date.now() - started;
		started = Date.now();
		await store.warm();
		const warmMs = Date.now() - started;
		const stats = store.stats();

		const latencies: number[] = [];
		let recall = 0;
		for (let index = 0; index < QUERIES; index++) {
			started = performance.now();
			const hits = store.query(queries[index], 10);
			latencies.push(performance.now() - started);
			const found = new Set(hits.map(hit => hit.symbol));
			recall += truth[index].length === 0 ? 1 : truth[index].filter(symbol => found.has(symbol)).length / truth[index].length;
		}
		latencies.sort((a, b) => a - b);

		// What the query cost before: read every float blob, decode it and score it with cosine.
		const exactLatencies: number[] = [];
		for (let index = 0; index < 10; index++) {
			started = performance.now();
			(store as unknown as { exact(q: number[], l: number): unknown }).exact(queries[index], 10);
			exactLatencies.push(performance.now() - started);
		}
		exactLatencies.sort((a, b) => a - b);

		console.log(JSON.stringify({
			kind,
			mode: label,
			rows: ROWS,
			dims: DIMS,
			insertMs,
			firstQueryMs_includingIndexLoad: coldMs,
			backgroundTrainingMs: warmMs,
			ivf: stats.usesIvf,
			cells: stats.cells,
			annMB: Number((stats.annBytes / 1e6).toFixed(1)),
			annQueryMs_p50: Number(latencies[Math.floor(QUERIES / 2)].toFixed(2)),
			annQueryMs_p95: Number(latencies[Math.floor(QUERIES * 0.95)].toFixed(2)),
			recallAt10: Number((recall / QUERIES).toFixed(3)),
			bruteForceSqlScanMs_p50: Number(exactLatencies[5].toFixed(1)),
		}));
		store.close();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

void (async () => {
	await run('clustered', 'default', {});
	await run('uniform', 'default', {});
	await run('clustered', 'forced-ivf', { ivfMinRows: 4_000 });
	await run('uniform', 'forced-ivf', { ivfMinRows: 4_000 });
})();
