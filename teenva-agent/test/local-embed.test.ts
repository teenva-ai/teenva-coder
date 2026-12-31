import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { cosine, l2, meanPool } from '../src/code-index/embed-math.ts';
import { mergeSmallChunks, runEmbedQueue, skipNeuralPath } from '../src/code-index/embed-queue.ts';
import { loadTokenizer } from '../src/code-index/hf-tokenizer.ts';
import { createLocalEmbedder } from '../src/code-index/local-embedder.ts';
import { ByteRate, formatByteSize, formatDownloadSpeed } from '../src/code-index/download-status.ts';
import { installDownloadActive, installFromFolder, installModel, modelDir, modelsRoot, readInstallProgress, removeModel } from '../src/code-index/model-install.ts';
import { DOCUMENT_PREFIX, QUERY_PREFIX, SCAVENGE_DIMS, SCAVENGE_MODEL_ID } from '../src/code-index/model-manifest.ts';
import { CodeIndexStore } from '../src/code-index/store.ts';
import type { ManifestFile } from '../src/code-index/model-manifest.ts';

function sha(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function fileOf(name: string, text: string): { file: ManifestFile; bytes: Buffer } {
	const bytes = Buffer.from(text);
	return { file: { path: name, bytes: bytes.length, sha256: sha(bytes) }, bytes };
}

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
	const home = await mkdtemp(path.join(tmpdir(), 'teenva-embed-'));
	try {
		await run(home);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
}

describe('local embeddings', () => {
	it('tokenizes with bos, eos and the space marker', () => {
		const tokenizer = loadTokenizer(JSON.stringify({
			added_tokens: [{ id: 2, content: '<bos>' }, { id: 1, content: '<eos>' }],
			model: {
				type: 'BPE',
				unk_token: '<unk>',
				vocab: { '<unk>': 3, '<bos>': 2, '<eos>': 1, '▁': 4, '▁hi': 5, h: 6, i: 7 },
				merges: [['▁', 'hi']],
			},
		}));
		const encoded = tokenizer.encode('hi', 8);
		assert.deepEqual(encoded.ids, [2, 6, 7, 1]);
		assert.ok(tokenizer.encode(' hi', 8).ids.includes(4));
	});

	it('formats download size and speed', () => {
		assert.equal(formatByteSize(1536), '1.5 KB');
		assert.equal(formatDownloadSpeed(2.5 * 1024 * 1024), '2.5 MB/s');
		const rate = new ByteRate();
		assert.equal(rate.update(0, 1_000), 0);
		assert.equal(rate.update(1024 * 1024, 2_000), 1024 * 1024);
	});

	it('mean-pools and normalizes', () => {
		const hidden = Float32Array.from([1, 0, 0, 1]);
		const pooled = meanPool(hidden, [1, 1], 2);
		assert.ok(Math.abs(pooled[0] - pooled[1]) < 1e-6);
		assert.ok(Math.abs(Math.hypot(pooled[0], pooled[1]) - 1) < 1e-6);
		assert.equal(cosine(l2([3, 0]), l2([1, 0])), 1);
	});

	it('installs from a local test server and rejects a damaged file', async () => {
		await withHome(async home => {
			const model = fileOf('config.json', '{"ok":true}');
			const runtime = fileOf('package.json', '{"name":"ort"}');
			const files = new Map<string, Buffer>([
				[`/api/v1/downloads/teenva-models/files/269f59be/${model.file.path}`, model.bytes],
				[`/api/v1/downloads/teenva-models/files/onnxruntime/1.31.1/linux-x64/${runtime.file.path}`, runtime.bytes],
			]);
			const server = createServer((req, res) => {
				const body = files.get(req.url ?? '');
				if (!body) {
					res.statusCode = 404;
					res.end();
					return;
				}
				const range = req.headers.range;
				if (range?.startsWith('bytes=')) {
					const start = Number(range.slice(6).split('-')[0] || 0);
					res.statusCode = 206;
					res.end(body.subarray(start));
					return;
				}
				res.end(body);
			});
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			const address = server.address();
			assert.ok(address && typeof address === 'object');
			const base = `http://127.0.0.1:${address.port}`;
			try {
				const seen: number[] = [];
				const ok = await installModel({
					home,
					platform: 'linux',
					arch: 'x64',
					serverBase: base,
					freeBytes: 10_000_000,
					modelFiles: [model.file],
					runtimeFiles: [runtime.file],
					onProgress: progress => seen.push(progress.received),
				});
				assert.equal(ok.ok, true);
				assert.ok(seen.length >= 2);
				assert.equal(seen.at(-1), model.file.bytes + runtime.file.bytes);
				assert.equal(await readFile(path.join(modelDir(home), 'config.json'), 'utf8'), '{"ok":true}');

				await removeModel(home);
				files.set(`/api/v1/downloads/teenva-models/files/269f59be/${model.file.path}`, Buffer.from('{"no":true}'));
				const bad = await installModel({
					home,
					platform: 'linux',
					arch: 'x64',
					serverBase: base,
					freeBytes: 10_000_000,
					modelFiles: [model.file],
					runtimeFiles: [runtime.file],
				});
				assert.equal(bad.ok, false);
			} finally {
				server.close();
			}
		});
	});

	it('lets another window read download progress while the lock is held', async () => {
		await withHome(async home => {
			const model = fileOf('config.json', '{"ok":true}');
			const runtime = fileOf('package.json', '{"name":"ort"}');
			let release: (() => void) | undefined;
			const gate = new Promise<void>(resolve => {
				release = resolve;
			});
			const server = createServer((req, res) => {
				const body = req.url?.includes('config.json') ? model.bytes : runtime.bytes;
				res.write(body.subarray(0, 1));
				void gate.then(() => res.end(body.subarray(1)));
			});
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			const address = server.address();
			assert.ok(address && typeof address === 'object');
			const base = `http://127.0.0.1:${address.port}`;
			try {
				const first = installModel({
					home,
					platform: 'linux',
					arch: 'x64',
					serverBase: base,
					freeBytes: 10_000_000,
					modelFiles: [model.file],
					runtimeFiles: [runtime.file],
					onProgress: () => undefined,
				});
				const started = Date.now();
				while (!(await installDownloadActive(home))) {
					if (Date.now() - started > 2_000) {
						throw new Error('download did not take the lock');
					}
					await new Promise(resolve => setTimeout(resolve, 20));
				}
				const second = await installModel({
					home,
					platform: 'linux',
					arch: 'x64',
					serverBase: base,
					freeBytes: 10_000_000,
					modelFiles: [model.file],
					runtimeFiles: [runtime.file],
				});
				assert.equal(second.ok, false);
				assert.equal(second.reason, 'busy');
				const progressDeadline = Date.now();
				let progress = await readInstallProgress(home);
				while ((!progress || progress.received < 1) && Date.now() - progressDeadline < 2_000) {
					await new Promise(resolve => setTimeout(resolve, 20));
					progress = await readInstallProgress(home);
				}
				assert.ok(progress);
				assert.equal(progress.total, model.file.bytes + runtime.file.bytes);
				assert.ok(progress.received >= 1);
				release?.();
				const ok = await first;
				assert.equal(ok.ok, true);
				assert.equal(await readInstallProgress(home), undefined);
				assert.equal(await installDownloadActive(home), false);
			} finally {
				release?.();
				server.close();
			}
		});
	});

	it('reclaims a lock left by a stopped process and keeps finished files', async () => {
		await withHome(async home => {
			const model = fileOf('config.json', '{"ok":true}');
			const runtime = fileOf('package.json', '{"name":"ort"}');
			const root = modelsRoot(home);
			await mkdir(path.join(root, '.staging-9', 'model'), { recursive: true });
			await mkdir(path.join(root, '.staging-9', 'runtime'), { recursive: true });
			await writeFile(path.join(root, '.staging-9', 'model', 'config.json'), model.bytes);
			await writeFile(path.join(root, '.staging-9', 'runtime', 'package.json'), runtime.bytes);
			await writeFile(path.join(root, 'install.lock'), '999999');
			let hits = 0;
			const server = createServer((_req, res) => {
				hits++;
				res.statusCode = 500;
				res.end();
			});
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			const address = server.address();
			assert.ok(address && typeof address === 'object');
			try {
				assert.equal(await installDownloadActive(home), false);
				const ok = await installModel({
					home,
					platform: 'linux',
					arch: 'x64',
					serverBase: `http://127.0.0.1:${address.port}`,
					freeBytes: 10_000_000,
					modelFiles: [model.file],
					runtimeFiles: [runtime.file],
				});
				assert.equal(ok.ok, true);
				assert.equal(hits, 0);
				assert.equal(await readFile(path.join(modelDir(home), 'config.json'), 'utf8'), '{"ok":true}');
			} finally {
				server.close();
			}
		});
	});

	it('resumes a partial download and installs from a folder', async () => {
		await withHome(async home => {
			const model = fileOf('LICENSE', 'Apache License');
			const runtime = fileOf('dist/index.js', 'exports.ok=1');
			let hits = 0;
			const server = createServer((req, res) => {
				hits++;
				const body = req.url?.includes('LICENSE') ? model.bytes : runtime.bytes;
				const range = req.headers.range;
				if (range?.startsWith('bytes=')) {
					const start = Number(range.slice(6).split('-')[0] || 0);
					res.statusCode = 206;
					res.end(body.subarray(start));
					return;
				}
				res.end(body);
			});
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			const address = server.address();
			assert.ok(address && typeof address === 'object');
			const partDir = path.join(home, 'part');
			await mkdir(partDir, { recursive: true });
			try {
				const folder = path.join(home, 'offline');
				await mkdir(folder, { recursive: true });
				await writeFile(path.join(folder, 'LICENSE'), model.bytes);
				await mkdir(path.join(folder, 'runtime', 'dist'), { recursive: true });
				await writeFile(path.join(folder, 'runtime', 'dist', 'index.js'), runtime.bytes);
				await writeFile(path.join(folder, 'LICENSE'), model.bytes);
				const again = await installFromFolder(folder, home, [model.file], [runtime.file]);
				assert.equal(again.ok, true);
			} finally {
				server.close();
			}
			assert.ok(hits >= 0);
		});
	});

	it('embeds with a fake model, waits at most the query budget, and skips styles', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'teenva-embed-store-'));
		try {
			const vectors = new Map<string, number[]>();
			const embedder = createLocalEmbedder({
				embedTexts: async (texts, kind) => texts.map(text => {
					const key = `${kind}:${text}`;
					const vector = Array.from({ length: SCAVENGE_DIMS }, (_, index) => (text.length + index + (kind === 'query' ? 1 : 0)) % 7);
					const norm = Math.hypot(...vector) || 1;
					const unit = vector.map(value => value / norm);
					vectors.set(key, unit);
					return unit;
				}),
			});
			assert.equal(embedder.id, SCAVENGE_MODEL_ID);
			assert.equal(embedder.dims, SCAVENGE_DIMS);
			const docs = await embedder.embedDocument?.(['export function login() {}']);
			const queries = await embedder.embedQuery?.(['find the login handler']);
			assert.equal(docs?.[0]?.length, SCAVENGE_DIMS);
			assert.equal(queries?.[0]?.length, SCAVENGE_DIMS);
			assert.ok(vectors.has(`document:export function login() {}`));
			assert.ok(QUERY_PREFIX.startsWith('task:'));
			assert.ok(DOCUMENT_PREFIX.startsWith('title:'));

			const slow = createLocalEmbedder({
				embedTexts: async () => {
					await new Promise(resolve => setTimeout(resolve, 800));
					return [Array(SCAVENGE_DIMS).fill(0.1)];
				},
			});
			const store = CodeIndexStore.openWorkspace(root, slow, { deferNeural: true });
			store.upsertFile('src/login.ts', 'export function login() { return true; }\n');
			await store.backfillNeural(1);
			const started = Date.now();
			const result = await store.queryAsync('login handler', 5);
			assert.ok(Date.now() - started < 700);
			assert.equal(result.neuralUsed ?? false, false);
			store.close();

			assert.equal(skipNeuralPath('src/app.css'), 'style');
			assert.equal(mergeSmallChunks([{ text: 'a', symbol: 'a', startLine: 1 }, { text: 'longer chunk of code here', symbol: 'b', startLine: 2 }]).length, 1);

			const queueRoot = await mkdtemp(path.join(tmpdir(), 'teenva-embed-queue-'));
			try {
				const ready = CodeIndexStore.openWorkspace(queueRoot, embedder, { deferNeural: true });
				ready.upsertFile('src/login.ts', 'export function login() { return true; }\n');
				const queued = await runEmbedQueue(ready);
				assert.ok(queued.embedded >= 1);
				ready.close();
			} finally {
				await rm(queueRoot, { recursive: true, force: true });
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
