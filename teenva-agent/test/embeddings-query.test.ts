import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CodeIndexStore } from '../src/code-index/store.ts';
import {
	DEFAULT_QUERY_TASK,
	createEmbedder,
	formatQueryForEmbedding,
	resolveEmbedDims,
	resolveQueryInstruction,
	truncateMatryoshka,
} from '../src/code-index/embeddings.ts';
import { VectorStore } from '../src/code-index/vector-store.ts';

function recordingEmbedder(model: string, dims: number, seen: string[], extra: Record<string, unknown> = {}) {
	return createEmbedder({
		enabled: true,
		model,
		dims,
		embedTexts: async texts => {
			seen.push(...texts);
			return texts.map((text, index) => {
				const vector = new Array<number>(dims).fill(0);
				vector[(text.length + index) % dims] = 1;
				return vector;
			});
		},
		...extra,
	});
}

describe('query instruction prefix (3.5.F2)', () => {
	it('wraps queries for qwen3 models and leaves documents plain', async () => {
		const seen: string[] = [];
		const embedder = recordingEmbedder('qwen3-embedding:4b', 8, seen);
		await embedder.embedDocument!(['function openDatabase() {}']);
		await embedder.embedQuery!(['where do we open the database']);
		assert.equal(seen[0], 'function openDatabase() {}');
		assert.equal(
			seen[1],
			`Instruct: ${DEFAULT_QUERY_TASK}\nQuery: where do we open the database`,
		);
		assert.match(seen[1], /^Instruct: Given a code search query, retrieve relevant code snippets that answer the query\nQuery: /);
	});

	it('uses no prefix for other embedder models', async () => {
		const seen: string[] = [];
		const embedder = recordingEmbedder('nomic-embed-text', 8, seen);
		await embedder.embedQuery!(['find users']);
		assert.deepEqual(seen, ['find users']);
	});

	it('is overridable by env: custom task, template, and off values', () => {
		assert.equal(resolveQueryInstruction('qwen3-embedding:4b', {}), DEFAULT_QUERY_TASK);
		assert.equal(resolveQueryInstruction('nomic-embed-text', {}), undefined);
		assert.equal(resolveQueryInstruction('qwen3-embedding:4b', { TEENVA_EMBED_QUERY_INSTRUCTION: 'find the function' }), 'find the function');
		assert.equal(resolveQueryInstruction('qwen3-embedding:4b', { TEENVA_EMBED_QUERY_INSTRUCTION: 'none' }), undefined);
		assert.equal(resolveQueryInstruction('qwen3-embedding:4b', { TEENVA_EMBED_QUERY_INSTRUCTION: '0' }), undefined);
		// A non-qwen model can opt in.
		assert.equal(resolveQueryInstruction('bge-m3', { TEENVA_EMBED_QUERY_INSTRUCTION: 'search code' }), 'search code');
		assert.equal(formatQueryForEmbedding('search code', 'x'), 'Instruct: search code\nQuery: x');
		assert.equal(formatQueryForEmbedding('<q>{query}</q>', 'x'), '<q>x</q>');
		assert.equal(formatQueryForEmbedding(undefined, 'x'), 'x');
	});

	it('honours an explicit config and disabling it per embedder', async () => {
		const seen: string[] = [];
		await recordingEmbedder('qwen3-embedding:4b', 8, seen, { queryInstruction: null }).embedQuery!(['a']);
		await recordingEmbedder('whatever', 8, seen, { queryInstruction: 'task' }).embedQuery!(['b']);
		assert.deepEqual(seen, ['a', 'Instruct: task\nQuery: b']);
	});

	it('queryNeural embeds the query with the instruction while stored documents never carry it', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-qprefix-'));
		try {
			const seen: string[] = [];
			const embedder = recordingEmbedder('qwen3-embedding:4b', 32, seen);
			const store = CodeIndexStore.openWorkspace(root, embedder);
			await store.upsertFileAsync('src/db.ts', 'export function openDatabase() {\n  return connect();\n}\n');
			const documents = seen.length;
			assert.ok(documents > 0);
			assert.ok(seen.every(text => !text.startsWith('Instruct:')), 'documents must be embedded plain');
			await store.queryAsync('where do we open the database connection?', 8);
			const queryTexts = seen.slice(documents);
			assert.ok(queryTexts.some(text => text.startsWith('Instruct: ') && text.includes('\nQuery: where do we open the database connection?')));
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('falls back to embed() for an embedder without embedQuery', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-qprefix-legacy-'));
		try {
			const seen: string[] = [];
			const inner = recordingEmbedder('fake', 16, seen);
			const legacy = { id: inner.id, dims: inner.dims, enabled: true, embed: inner.embed };
			const store = CodeIndexStore.openWorkspace(root, legacy);
			await store.upsertFileAsync('src/a.ts', 'export function alpha() { return 1; }\n');
			const result = await store.queryAsync('alpha', 4);
			assert.ok(result.hits.length > 0);
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('Matryoshka truncation (3.5.F3)', () => {
	it('parses TEENVA_EMBED_DIMS safely and defaults to 2560', () => {
		assert.equal(resolveEmbedDims(undefined), 2560);
		assert.equal(resolveEmbedDims(''), 2560);
		assert.equal(resolveEmbedDims('512'), 512);
		assert.equal(resolveEmbedDims('1024'), 1024);
		assert.equal(resolveEmbedDims('abc'), 2560);
		assert.equal(resolveEmbedDims('12.5'), 2560);
		assert.equal(resolveEmbedDims('4'), 2560);
		assert.equal(resolveEmbedDims('999999'), 2560);
	});

	it('keeps the leading components and re-normalises to unit length', () => {
		const full = Array.from({ length: 16 }, (_, index) => index + 1);
		const cut = truncateMatryoshka(full, 4);
		assert.equal(cut.length, 4);
		const norm = Math.hypot(...cut);
		assert.ok(Math.abs(norm - 1) < 1e-9);
		const ratio = cut[1] / cut[0];
		assert.ok(Math.abs(ratio - 2) < 1e-9, 'prefix proportions preserved');
	});

	it('truncates documents and queries identically', async () => {
		const full = Array.from({ length: 64 }, (_, index) => Math.sin(index + 1));
		const embedder = createEmbedder({ enabled: true, model: 'bge', dims: 16, embedTexts: async texts => texts.map(() => full) });
		const [doc] = await embedder.embedDocument!(['x']);
		const [query] = await embedder.embedQuery!(['x']);
		assert.equal(doc.length, 16);
		assert.equal(query.length, 16);
		assert.deepEqual(doc, query);
		assert.deepEqual(doc, truncateMatryoshka(full, 16));
	});
});

describe('dimension mismatch safety (3.5.F3)', () => {
	function unit(seed: number, dims: number): number[] {
		const vector = Array.from({ length: dims }, (_, index) => Math.sin(seed * 12.9898 + index * 78.233));
		const norm = Math.hypot(...vector);
		return vector.map(value => value / norm);
	}

	it('drops rows written with other dims when reopened, and never compares different sizes', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-dims-'));
		try {
			const file = path.join(dir, 'v.sqlite');
			const wide = new VectorStore(file, 32, 'qwen3-embedding:4b');
			wide.upsertRecords([
				{ path: 'a.ts', symbol: 'a', startLine: 1, text: 'a', contentHash: 'h', vector: unit(1, 32) },
				{ path: 'b.ts', symbol: 'b', startLine: 1, text: 'b', contentHash: 'h', vector: unit(2, 32) },
			]);
			assert.equal(wide.count(), 2);
			assert.equal(wide.countForPath('a.ts'), 1);
			// A query of the wrong length is refused, not truncated or padded.
			assert.deepEqual(wide.query(unit(1, 16), 5), []);
			wide.close();

			const narrow = new VectorStore(file, 16, 'qwen3-embedding:4b');
			assert.equal(narrow.invalidatedRows, 2);
			assert.equal(narrow.count(), 0);
			assert.equal(narrow.countForPath('a.ts'), 0, 'stale rows must not block re-embedding');
			assert.deepEqual(narrow.query(unit(1, 16), 5), []);
			assert.deepEqual(narrow.query(unit(1, 32), 5), []);
			narrow.upsertRecords([{ path: 'a.ts', symbol: 'a', startLine: 1, text: 'a', contentHash: 'h', vector: unit(1, 16) }]);
			assert.equal(narrow.query(unit(1, 16), 5)[0]?.symbol, 'a');
			narrow.close();

			const same = new VectorStore(file, 16, 'qwen3-embedding:4b');
			assert.equal(same.invalidatedRows, 0, 'unchanged dims keep their vectors');
			assert.equal(same.count(), 1);
			same.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('also invalidates when the embedder model changes', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-embedder-change-'));
		try {
			const file = path.join(dir, 'v.sqlite');
			const first = new VectorStore(file, 8, 'model-a');
			first.upsertRecords([{ path: 'a.ts', symbol: 'a', startLine: 1, text: 'a', contentHash: 'h', vector: unit(1, 8) }]);
			first.close();
			const second = new VectorStore(file, 8, 'model-b');
			assert.equal(second.invalidatedRows, 1);
			assert.equal(second.count(), 0);
			second.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
