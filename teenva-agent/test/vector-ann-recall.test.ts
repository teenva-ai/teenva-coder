import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { AnnIndex, quantizeInt8 } from '../src/code-index/ann.ts';
import { ANN_BRUTE_LIMIT, VectorStore } from '../src/code-index/vector-store.ts';

const DIMS = 64;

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

function gaussian(random: () => number): number {
	return Math.sqrt(-2 * Math.log(random() || 1e-12)) * Math.cos(2 * Math.PI * random());
}

function unitGauss(random: () => number, dims: number): number[] {
	const out = Array.from({ length: dims }, () => gaussian(random));
	const norm = Math.hypot(...out);
	return out.map(value => value / norm);
}

function around(center: number[], random: () => number, tau: number): number[] {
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

function clusteredSet(rows: number, dims: number, seed: number) {
	const random = rng(seed);
	const centers = Array.from({ length: 60 }, () => unitGauss(random, dims));
	const vectors = Array.from({ length: rows }, (_, index) => around(centers[index % centers.length], random, 1));
	const queries = Array.from({ length: 40 }, () => around(centers[Math.floor(random() * centers.length)], random, 1));
	return { vectors, queries };
}

function record(index: number, vector: number[]) {
	return {
		path: `src/f${Math.floor(index / 4)}.ts`,
		symbol: `s${index}`,
		startLine: index % 4,
		text: `chunk ${index}`,
		contentHash: 'h',
		vector,
	};
}

describe('vector store ANN: recall and latency (3.1.F3 / 3.6.F2)', () => {
	it('IVF multi-probe keeps recall@10 >= 0.9 against exact search on clustered vectors', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-recall-'));
		try {
			const { vectors, queries } = clusteredSet(6_000, DIMS, 7);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench', { ivfMinRows: 1_000, backgroundTraining: false });
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			let recall = 0;
			for (const query of queries) {
				const truth = vectors
					.map((vector, index) => ({ index, score: dot(query, vector) }))
					.sort((a, b) => b.score - a.score)
					.slice(0, 10)
					.filter(item => item.score > 0.15)
					.map(item => `s${item.index}`);
				const found = new Set(store.query(query, 10).map(hit => hit.symbol));
				recall += truth.length === 0 ? 1 : truth.filter(symbol => found.has(symbol)).length / truth.length;
			}
			recall /= queries.length;
			assert.ok(store.stats().usesIvf, 'the IVF cells must have been trained');
			assert.ok(recall >= 0.9, `recall@10 was ${recall.toFixed(3)}`);
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('is much faster than reading and scoring every blob, with the same top hit', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-latency-'));
		try {
			const dims = 128;
			const { vectors, queries } = clusteredSet(8_000, dims, 11);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), dims, 'bench', { ivfMinRows: 1_000, backgroundTraining: false });
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			store.query(queries[0], 10); // loads the index and trains the cells
			const exact = (store as unknown as { exact(q: number[], l: number): Array<{ symbol: string }> });
			const time = (run: () => unknown) => {
				const samples: number[] = [];
				for (let index = 0; index < 15; index++) {
					const started = performance.now();
					run();
					samples.push(performance.now() - started);
				}
				return samples.sort((a, b) => a - b)[7];
			};
			const annMs = time(() => store.query(queries[1], 10));
			const exactMs = time(() => exact.exact(queries[1], 10));
			assert.equal(store.query(queries[1], 10)[0]?.symbol, exact.exact(queries[1], 10)[0]?.symbol);
			assert.ok(annMs * 3 < exactMs, `ann ${annMs.toFixed(2)} ms vs exact scan ${exactMs.toFixed(2)} ms`);
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('flat int8 scan above the brute-force limit finds exact matches and respects the score floor', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-flat-'));
		try {
			const { vectors } = clusteredSet(ANN_BRUTE_LIMIT + 300, DIMS, 3);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench');
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			const hits = store.query(vectors[123], 5);
			assert.equal(hits[0]?.symbol, 's123');
			assert.ok(hits.every(hit => hit.score > 0.15));
			assert.equal(store.stats().usesIvf, false);
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('keeps small indexes exact (no ANN structure is built at or below the limit)', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-small-'));
		try {
			const { vectors } = clusteredSet(ANN_BRUTE_LIMIT - 10, DIMS, 5);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench');
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			assert.equal(store.query(vectors[5], 3)[0]?.symbol, 's5');
			assert.equal(store.stats().annLoaded, false);
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('stays correct across writes without retraining: removals vanish, additions are found', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-writes-'));
		try {
			const { vectors } = clusteredSet(3_000, DIMS, 9);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench', { ivfMinRows: 1_000, backgroundTraining: false });
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			assert.equal(store.query(vectors[10], 3)[0]?.symbol, 's10');
			assert.ok(store.stats().usesIvf);
			// remove the file holding s8..s11
			store.removePath('src/f2.ts');
			assert.ok(!store.query(vectors[10], 20).some(hit => hit.path === 'src/f2.ts'));
			// add a brand new vector
			const added = unitGauss(rng(99), DIMS);
			store.replaceFile('src/new.ts', [{ path: 'src/new.ts', symbol: 'fresh', startLine: 1, text: 'fresh', contentHash: 'x', vector: added }]);
			assert.equal(store.query(added, 3)[0]?.symbol, 'fresh');
			// replace it with another vector: the old one must not match any more
			const replaced = unitGauss(rng(100), DIMS);
			store.replaceFile('src/new.ts', [{ path: 'src/new.ts', symbol: 'fresh2', startLine: 1, text: 'fresh2', contentHash: 'y', vector: replaced }]);
			assert.equal(store.query(replaced, 3)[0]?.symbol, 'fresh2');
			assert.ok(!store.query(added, 10).some(hit => hit.symbol === 'fresh'));
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('picks up writes made through another connection (data_version) and upgrades rows without int8 codes', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-version-'));
		try {
			const file = path.join(dir, 'v.sqlite');
			const { vectors } = clusteredSet(1_200, DIMS, 13);
			const a = new VectorStore(file, DIMS, 'bench');
			a.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			assert.equal(a.query(vectors[0], 1)[0]?.symbol, 's0'); // loads the index
			const b = new VectorStore(file, DIMS, 'bench');
			const extra = unitGauss(rng(5), DIMS);
			b.upsertRecords([{ path: 'x.ts', symbol: 'other-writer', startLine: 1, text: 'x', contentHash: 'h', vector: extra }]);
			b.close();
			assert.equal(a.query(extra, 1)[0]?.symbol, 'other-writer');
			a.close();

			// Rows from before the int8 column: blank the codes, reopen, query.
			const raw = new DatabaseSync(file);
			raw.exec('UPDATE vectors SET qvector = NULL, qscale = NULL');
			raw.close();
			const c = new VectorStore(file, DIMS, 'bench');
			assert.equal(c.query(vectors[7], 1)[0]?.symbol, 's7');
			c.close();
			const verify = new DatabaseSync(file);
			const remaining = verify.prepare('SELECT COUNT(*) AS n FROM vectors WHERE qvector IS NULL').get() as { n: number };
			verify.close();
			assert.equal(remaining.n, 0, 'legacy rows are quantized and persisted once');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('pages the int8 column when the index would exceed its memory cap', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-paged-'));
		try {
			const { vectors } = clusteredSet(1_000, DIMS, 21);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench', { annMaxBytes: 1_000 });
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			assert.equal(store.query(vectors[42], 3)[0]?.symbol, 's42');
			assert.equal(store.stats().annLoaded, false);
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('background training never blocks a query and finishes with warm()', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-warm-'));
		try {
			const { vectors } = clusteredSet(3_000, DIMS, 17);
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'bench', { ivfMinRows: 1_000 });
			store.upsertRecords(vectors.map((vector, index) => record(index, vector)));
			assert.equal(store.query(vectors[1], 1)[0]?.symbol, 's1');
			assert.equal(store.stats().usesIvf, false, 'cells are not ready on the first query');
			await store.warm();
			assert.equal(store.stats().usesIvf, true);
			assert.equal(store.query(vectors[2], 1)[0]?.symbol, 's2');
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('AnnIndex', () => {
	it('quantizes symmetrically and the int8 dot product tracks the float one', () => {
		const random = rng(1);
		const a = unitGauss(random, 256);
		const b = unitGauss(random, 256);
		const index = new AnnIndex({ dims: 256 });
		index.add(1, a);
		const approx = index.search(b, 1)[0]!.score;
		assert.ok(Math.abs(approx - dot(a, b)) < 0.02);
		const q = quantizeInt8(new Array(8).fill(0));
		assert.equal(q.scale, 0);
	});

	it('returns nothing for an empty index or a wrong-sized query', () => {
		const index = new AnnIndex({ dims: 8 });
		assert.deepEqual(index.search(new Float32Array(8), 3), []);
		index.add(1, new Array(8).fill(0.3));
		assert.deepEqual(index.search(new Float32Array(4), 3), []);
	});
});
