import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	configureEmbedder,
	formatScore,
	meanReciprocalRank,
	recallAtK,
	type JudgedQuery,
} from '../src/code-index/index.ts';

configureEmbedder({ enabled: false });

const fixtureRoot = path.join(import.meta.dirname, 'fixtures/where-is');

function sourceFiles(directory: string): Array<{ path: string; content: string }> {
	const found: Array<{ path: string; content: string }> = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			found.push(...sourceFiles(full));
			continue;
		}
		if (entry.name.endsWith('.ts')) {
			found.push({ path: path.relative(fixtureRoot, full).replace(/\\/g, '/'), content: readFileSync(full, 'utf8') });
		}
	}
	return found;
}

function readQuestions(): JudgedQuery[] {
	const parsed: unknown = JSON.parse(readFileSync(path.join(fixtureRoot, 'questions.json'), 'utf8'));
	if (!Array.isArray(parsed)) {
		return [];
	}
	const questions: JudgedQuery[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			continue;
		}
		const record = Object.fromEntries(Object.entries(item));
		if (typeof record.query === 'string' && typeof record.path === 'string' && typeof record.symbol === 'string') {
			questions.push({ query: record.query, path: record.path, symbol: record.symbol });
		}
	}
	return questions;
}

describe('code index retrieval evals', () => {
	it('scores Recall@K and MRR on the where-is fixture', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-eval-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			for (const file of sourceFiles(path.join(fixtureRoot, 'src'))) {
				await store.upsertFileAsync(file.path, file.content);
			}
			const questions = readQuestions();
			assert.equal(questions.length, 8);

			const ranked = [];
			for (const expected of questions) {
				const result = await store.queryAsync(expected.query, 8);
				ranked.push({
					expected,
					hits: result.hits.map(hit => ({ path: hit.path, symbol: hit.symbol })),
				});
			}

			const r1 = recallAtK(ranked, 1);
			const r3 = recallAtK(ranked, 3);
			const r5 = recallAtK(ranked, 5);
			const mrr = meanReciprocalRank(ranked);

			assert.equal(r1, 1, `Recall@1 expected 8/8, got ${formatScore(r1, questions.length)}`);
			assert.equal(r3, 1);
			assert.equal(r5, 1);
			assert.equal(mrr, 1, `MRR expected 1.0, got ${mrr}`);

			// Keep a stable printable report for docs/baseline.
			const report = [
				`Recall@1 ${formatScore(r1, questions.length)}`,
				`Recall@3 ${formatScore(r3, questions.length)}`,
				`Recall@5 ${formatScore(r5, questions.length)}`,
				`MRR ${mrr.toFixed(3)}`,
			];
			assert.deepEqual(report, [
				'Recall@1 8/8 (100.0%)',
				'Recall@3 8/8 (100.0%)',
				'Recall@5 8/8 (100.0%)',
				'MRR 1.000',
			]);

			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
