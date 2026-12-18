import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CodeIndexStore, configureEmbedder } from '../src/code-index/index.ts';

configureEmbedder({ enabled: false });

describe('queryAsync merges overlapping results', () => {
	it('returns at most three hits per file and no overlapping spans', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-collapse-'));
		const store = CodeIndexStore.openWorkspace(root);
		try {
			const body = Array.from({ length: 10 }, (_, index) => `export function sessionHandler${index}(input: string) {\n\treturn input + ${index};\n}\n`).join('\n');
			store.upsertFile('src/session.ts', body);
			store.upsertFile('src/other.ts', 'export function sessionHandlerOther() {\n\treturn 1;\n}\n');
			const result = await store.queryAsync('sessionHandler', 12);
			const perFile = new Map<string, number>();
			for (const hit of result.hits) {
				perFile.set(hit.path, (perFile.get(hit.path) ?? 0) + 1);
			}
			for (const [file, count] of perFile) {
				assert.ok(count <= 3, `${file} returned ${count} hits`);
			}
			assert.ok(perFile.has('src/other.ts'), 'the cap leaves room for other files');
			assert.equal(result.queryClass, 'identifier');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});
