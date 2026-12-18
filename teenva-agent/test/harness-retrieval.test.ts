import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	buildHarnessRetrievalBlock,
	harnessRetrievalMode,
	prependRetrieval,
} from '../src/harness/retrieval.ts';

describe('harness retrieval', () => {
	it('parses TEENVA_HARNESS_RETRIEVAL modes', () => {
		assert.equal(harnessRetrievalMode({}), 'off');
		assert.equal(harnessRetrievalMode({ TEENVA_HARNESS_RETRIEVAL: 'local' }), 'local');
		assert.equal(harnessRetrievalMode({ TEENVA_HARNESS_RETRIEVAL: 'on' }), 'local');
		assert.equal(harnessRetrievalMode({ TEENVA_HARNESS_RETRIEVAL: 'backend' }), 'backend');
		assert.equal(harnessRetrievalMode({ TEENVA_HARNESS_RETRIEVAL: 'OFF' }), 'off');
	});

	it('prepends a labelled block when non-empty', () => {
		assert.equal(prependRetrieval('do the thing', ''), 'do the thing');
		assert.match(prependRetrieval('do the thing', '# Relevant code\n\nfoo'), /Relevant code[\s\S]*do the thing/);
	});

	it('builds a local index pack from task files', async () => {
		const result = await buildHarnessRetrievalBlock({
			prompt: 'Rename openDatabase in src/db.ts and update callers',
			files: {
				'src/db.ts': 'export function openDatabase() { return 1; }\n',
				'src/app.ts': 'import { openDatabase } from "./db.ts";\nopenDatabase();\n',
				'src/other.ts': 'export const unused = 2;\n',
			},
			mode: 'local',
			tokenBudget: 2000,
		});
		assert.equal(result.mode, 'local');
		assert.ok(result.hitCount > 0, 'expected index hits');
		assert.match(result.text, /Relevant code \(retrieved from the index\)/);
		assert.match(result.text, /db\.ts|openDatabase/);
	});

	it('returns empty when mode is off', async () => {
		const result = await buildHarnessRetrievalBlock({
			prompt: 'Rename openDatabase',
			files: { 'src/db.ts': 'export function openDatabase() {}\n' },
			mode: 'off',
		});
		assert.equal(result.text, '');
		assert.equal(result.hitCount, 0);
	});
});
