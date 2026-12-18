/**
 * Dumps a corpus in the editor-to-server wire format (the exact `toWireFile` payload the editor posts to
 * `/agent-tools/code-index/upsert`) so the backend harness (`backend/tests/test_code_index_eval.py`) can build the
 * server mirror from real editor extraction instead of a re-implementation.
 *
 *   node --experimental-strip-types test/retrieval-export-wire.ts <repo> <out.json>
 *
 * Read-only on the repos. `TEENVA_RETRIEVAL_REPO_ROOTS` and `TEENVA_RETRIEVAL_SRC` work as in the ablation.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectCorpus, loadRealQuestionSet, repoAvailable } from './retrieval-corpus.ts';

const [repoName, target] = process.argv.slice(2);
if (!repoName || !target) {
	process.stderr.write('usage: retrieval-export-wire.ts <repo> <out.json>\n');
	process.exit(2);
}

const set = loadRealQuestionSet();
const spec = set.repos[repoName];
if (!spec || !repoAvailable(spec)) {
	process.stderr.write(`repo ${repoName} is not available\n`);
	process.exit(3);
}

const srcDir = process.env.TEENVA_RETRIEVAL_SRC || path.join(import.meta.dirname, '../src');
const load = (rel: string): Promise<Record<string, any>> => import(pathToFileURL(path.join(srcDir, rel)).href);
const { CodeIndexStore } = await load('code-index/store.ts');
const { createEmbedder } = await load('code-index/embeddings.ts');
const { toWireFile } = await load('code-index/wire.ts');

const dir = mkdtempSync(path.join(tmpdir(), 'teenva-wire-export-'));
try {
	const store = CodeIndexStore.openWorkspace(dir, createEmbedder({ enabled: false }));
	const mtimeMs = Date.UTC(2026, 0, 1);
	const wire: Array<Record<string, unknown>> = [];
	const files = collectCorpus(spec);
	const upserted = new Map<string, any>();
	for (const file of files) {
		upserted.set(file.path, await store.upsertFileAsync(file.path, file.content, mtimeMs));
	}
	// Imports resolve against the files known so far, so re-resolve once everything is in, then read each file back.
	store.reresolveImports?.();
	for (const file of files) {
		const first = upserted.get(file.path);
		if (!first || first.skipped) {
			continue;
		}
		const result = store.exportFile?.(file.path) ?? first;
		wire.push({ ...toWireFile(result), language: path.extname(file.path).slice(1), size: Buffer.byteLength(file.content), mtime_ms: mtimeMs });
	}
	store.close();
	writeFileSync(target, JSON.stringify({ repo: repoName, source: srcDir, files: wire }));
	process.stdout.write(`${repoName}: ${wire.length} files -> ${target}\n`);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
