/**
 * Editor embedder for Scavenge 270M. Talks to the shared helper process.
 * Tests inject `embedTexts` and never start the helper or download a model.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import type { Embedder } from './embeddings.ts';
import { DOCUMENT_PREFIX, QUERY_PREFIX, SCAVENGE_DIMS, SCAVENGE_MODEL_ID } from './model-manifest.ts';
import { modelDir, modelInstalled, modelsRoot, platformSupported, runtimeDir, runtimeInstalled } from './model-install.ts';

export const LOCAL_QUERY_TIMEOUT_MS = 500;
export { DOCUMENT_PREFIX, QUERY_PREFIX, SCAVENGE_DIMS, SCAVENGE_MODEL_ID };

export interface LocalEmbedderOptions {
	home?: string;
	helperPath?: string;
	enabled?: boolean;
	embedTexts?: (texts: string[], kind: 'query' | 'document') => Promise<number[][]>;
	ready?: () => boolean | Promise<boolean>;
}

let helper: ChildProcess | undefined;

export function helperSocket(home?: string): string {
	if (process.platform === 'win32') {
		return '\\\\.\\pipe\\teenva-coder-embed';
	}
	return path.join(modelsRoot(home), 'embed.sock');
}

export function createLocalEmbedder(options: LocalEmbedderOptions = {}): Embedder {
	const enabled = options.enabled !== false;
	const run = async (texts: string[], kind: 'query' | 'document'): Promise<number[][]> => {
		if (!enabled || texts.length === 0) {
			return [];
		}
		if (options.embedTexts) {
			return options.embedTexts(texts, kind);
		}
		if (!(await localModelReady(options.home))) {
			return [];
		}
		try {
			return await requestEmbed(texts, kind, options);
		} catch {
			return [];
		}
	};
	return {
		id: SCAVENGE_MODEL_ID,
		dims: SCAVENGE_DIMS,
		enabled,
		queryTimeoutMs: LOCAL_QUERY_TIMEOUT_MS,
		ready: () => {
			if (options.ready) {
				return Boolean(options.ready());
			}
			return Boolean(options.embedTexts);
		},
		embed: texts => run(texts, 'document'),
		embedDocument: texts => run(texts, 'document'),
		embedQuery: texts => run(texts, 'query'),
	};
}

export async function localModelReady(home?: string): Promise<boolean> {
	if (!platformSupported()) {
		return false;
	}
	return (await modelInstalled(home)) && (await runtimeInstalled(home));
}

async function requestEmbed(texts: string[], kind: 'query' | 'document', options: LocalEmbedderOptions): Promise<number[][]> {
	await ensureHelper(options);
	return new Promise((resolve, reject) => {
		const socket = net.createConnection(helperSocket(options.home));
		let buffer = '';
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error('timeout'));
		}, 30_000);
		socket.on('connect', () => {
			socket.write(`${JSON.stringify({ id: 1, op: 'embed', texts, kind })}\n`);
		});
		socket.on('data', chunk => {
			buffer += chunk.toString('utf8');
			const line = buffer.split('\n').find(item => item.trim());
			if (!line) {
				return;
			}
			clearTimeout(timer);
			socket.end();
			try {
				const payload = JSON.parse(line) as { ok?: boolean; vectors?: number[][] };
				resolve(payload.ok && payload.vectors ? payload.vectors : []);
			} catch (error) {
				reject(error);
			}
		});
		socket.on('error', error => {
			clearTimeout(timer);
			reject(error);
		});
	});
}

async function ensureHelper(options: LocalEmbedderOptions): Promise<void> {
	if (await ping(options.home)) {
		return;
	}
	const helperPath = options.helperPath || process.env.TEENVA_EMBED_HELPER;
	if (!helperPath) {
		throw new Error('helper');
	}
	if (!helper || helper.killed) {
		helper = spawn(process.execPath, [helperPath], {
			detached: true,
			stdio: 'ignore',
			env: {
				...process.env,
				TEENVA_EMBED_HOME: options.home ?? '',
				TEENVA_MODEL_ROOT: modelDir(options.home),
				TEENVA_ORT_ROOT: runtimeDir(options.home),
			},
		});
		helper.unref();
	}
	for (let attempt = 0; attempt < 40; attempt++) {
		if (await ping(options.home)) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, 50));
	}
	throw new Error('helper-start');
}

function ping(home?: string): Promise<boolean> {
	return new Promise(resolve => {
		const socket = net.createConnection(helperSocket(home));
		const timer = setTimeout(() => {
			socket.destroy();
			resolve(false);
		}, 200);
		socket.on('connect', () => socket.write(`${JSON.stringify({ id: 0, op: 'ping' })}\n`));
		socket.on('data', () => {
			clearTimeout(timer);
			socket.end();
			resolve(true);
		});
		socket.on('error', () => {
			clearTimeout(timer);
			resolve(false);
		});
	});
}
