/**
 * Shared embedding helper. One process per computer. Loads Scavenge through the
 * installed ONNX Runtime and exits after five idle minutes.
 */

import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { meanPool } from './embed-math.ts';
import { loadTokenizer, type HfBpeTokenizer } from './hf-tokenizer.ts';
import { DOCUMENT_PREFIX, QUERY_PREFIX, SCAVENGE_DIMS } from './model-manifest.ts';
import { modelDir, modelsRoot, runtimeDir } from './model-install.ts';

const IDLE_MS = 5 * 60_000;
const MAX_TOKENS = 512;

interface OrtTensor {
	data: Float32Array | number[];
	dims: number[];
}

interface OrtModule {
	InferenceSession: {
		create(model: string, options?: { executionProviders?: string[] }): Promise<{
			run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
			inputNames?: string[];
			outputNames?: string[];
		}>;
	};
	Tensor: new (type: string, data: BigInt64Array, dims: number[]) => unknown;
}

let idle: ReturnType<typeof setTimeout> | undefined;
let tokenizer: HfBpeTokenizer | undefined;
let session: Awaited<ReturnType<OrtModule['InferenceSession']['create']>> | undefined;
let ort: OrtModule | undefined;

function touch(): void {
	if (idle) {
		clearTimeout(idle);
	}
	idle = setTimeout(() => process.exit(0), IDLE_MS);
	(idle as unknown as { unref?: () => void }).unref?.();
}

function socketPath(home?: string): string {
	if (process.platform === 'win32') {
		return '\\\\.\\pipe\\teenva-coder-embed';
	}
	return path.join(modelsRoot(home), 'embed.sock');
}

async function load(): Promise<void> {
	if (session && tokenizer && ort) {
		return;
	}
	const home = process.env.TEENVA_EMBED_HOME || undefined;
	const runtime = process.env.TEENVA_ORT_ROOT || runtimeDir(home);
	const model = process.env.TEENVA_MODEL_ROOT || modelDir(home);
	const require = createRequire(path.join(runtime, 'package.json'));
	ort = require('./dist/index.js') as OrtModule;
	tokenizer = loadTokenizer(await readFile(path.join(model, 'tokenizer.json'), 'utf8'));
	session = await ort.InferenceSession.create(path.join(model, 'onnx', 'model_q8.onnx'), {
		executionProviders: ['cpu'],
	});
}

async function embedOne(text: string): Promise<number[]> {
	await load();
	if (!session || !tokenizer || !ort) {
		return [];
	}
	const encoded = tokenizer.encode(text, MAX_TOKENS);
	const ids = BigInt64Array.from(encoded.ids.map(id => BigInt(id)));
	const mask = BigInt64Array.from(encoded.attention.map(value => BigInt(value)));
	const feeds = {
		input_ids: new ort.Tensor('int64', ids, [1, ids.length]),
		attention_mask: new ort.Tensor('int64', mask, [1, ids.length]),
	};
	const output = await session.run(feeds);
	const sentence = output.sentence_embedding ?? output.sentence_embeddings;
	if (sentence?.data && sentence.data.length >= SCAVENGE_DIMS) {
		return Array.from(sentence.data).slice(0, SCAVENGE_DIMS);
	}
	const hidden = output.last_hidden_state ?? Object.values(output)[0];
	if (!hidden?.data) {
		return [];
	}
	const dims = hidden.dims[hidden.dims.length - 1] || SCAVENGE_DIMS;
	return meanPool(hidden.data instanceof Float32Array ? hidden.data : Float32Array.from(hidden.data), encoded.attention, dims);
}

async function handle(line: string): Promise<string> {
	touch();
	const request = JSON.parse(line) as { id?: number; op?: string; texts?: string[]; kind?: string };
	if (request.op === 'ping') {
		return JSON.stringify({ id: request.id, ok: true });
	}
	const prefix = request.kind === 'query' ? QUERY_PREFIX : DOCUMENT_PREFIX;
	const texts = (request.texts ?? []).map(text => text.startsWith(prefix) ? text : `${prefix}${text}`);
	const vectors: number[][] = [];
	for (const text of texts) {
		vectors.push(await embedOne(text.slice(0, 8_000)));
	}
	return JSON.stringify({ id: request.id, ok: true, vectors });
}

export async function startHelper(home?: string): Promise<net.Server> {
	touch();
	const server = net.createServer(socket => {
		let buffer = '';
		socket.on('data', chunk => {
			buffer += chunk.toString('utf8');
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				if (!line.trim()) {
					continue;
				}
				void handle(line).then(reply => socket.write(`${reply}\n`)).catch(error => {
					socket.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'embed' })}\n`);
				});
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(socketPath(home), () => resolve());
	});
	return server;
}

if (process.argv[1] && /embed-helper-main|embedHelper/.test(process.argv[1])) {
	void startHelper(process.env.TEENVA_EMBED_HOME).catch(error => {
		console.error(error);
		process.exit(1);
	});
}
