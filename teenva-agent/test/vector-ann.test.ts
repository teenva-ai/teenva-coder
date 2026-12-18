import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ANN_BRUTE_LIMIT, VectorStore } from '../src/code-index/vector-store.ts';

const DIMS = 64;

function unit(seed: number): number[] {
	const vector = Array.from({ length: DIMS }, (_, index) => Math.sin(seed * 12.9898 + index * 78.233));
	const norm = Math.hypot(...vector);
	return vector.map(value => value / norm);
}

describe('vector store ANN path', () => {
	it('queries an index above the brute-force limit without throwing and still finds the exact match', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-ann-'));
		try {
			const store = new VectorStore(path.join(dir, 'v.sqlite'), DIMS, 'test-embedder');
			const records = Array.from({ length: ANN_BRUTE_LIMIT + 50 }, (_, index) => ({
				path: `src/file${index}.ts`,
				symbol: `symbol${index}`,
				startLine: 1,
				text: `function symbol${index}() {}`,
				contentHash: `h${index}`,
				vector: unit(index + 1),
			}));
			store.upsertRecords(records);
			const hits = store.query(unit(7), 5, 'symbol6');
			assert.ok(hits.length > 0);
			assert.equal(hits[0]!.symbol, 'symbol6');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
