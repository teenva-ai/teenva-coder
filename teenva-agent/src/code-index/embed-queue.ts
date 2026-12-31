/**
 * Background neural embedding for the whole project. Useful files go first.
 * Generated files, styles and tiny leftover chunks are recorded so the queue does not retry them.
 */

import type { CodeIndexStore } from './store.ts';

const STYLE = /\.(?:css|scss|sass|less)$/i;
const SMALL = 40;

export interface EmbedQueueResult {
	embedded: number;
	skipped: number;
}

export function skipNeuralPath(filePath: string): string | undefined {
	if (STYLE.test(filePath)) {
		return 'style';
	}
	return undefined;
}

export function mergeSmallChunks<T extends { text: string; symbol: string; startLine: number }>(chunks: readonly T[]): T[] {
	const out: T[] = [];
	for (const chunk of chunks) {
		const previous = out[out.length - 1];
		if (previous && previous.text.length < SMALL) {
			out[out.length - 1] = { ...previous, text: `${previous.text}\n${chunk.text}` };
			continue;
		}
		out.push(chunk);
	}
	return out;
}

export function filePriority(filePath: string): number {
	const name = filePath.replace(/\\/g, '/').toLowerCase();
	if (/(^|\/)(readme|index|main|app|server)\./.test(name) || name.endsWith('/package.json')) {
		return 0;
	}
	if (name.startsWith('src/') || name.startsWith('app/') || name.startsWith('lib/')) {
		return 1;
	}
	return 2;
}

/** Embed every file that still lacks vectors. `limit` of 0 means the whole project. */
export async function runEmbedQueue(store: CodeIndexStore, limit = 0): Promise<EmbedQueueResult> {
	if (store.embedderReady && !store.embedderReady()) {
		return { embedded: 0, skipped: 0 };
	}
	const paths = [...store.listPaths()].sort((left, right) => filePriority(left) - filePriority(right) || left.localeCompare(right));
	let embedded = 0;
	let skipped = 0;
	for (const filePath of paths) {
		if (limit > 0 && embedded >= limit) {
			break;
		}
		const reason = skipNeuralPath(filePath);
		if (reason) {
			store.markNeuralSkipped(filePath, reason);
			skipped++;
			continue;
		}
		const done = await store.backfillNeural(1, filePath);
		if (done > 0) {
			embedded++;
		}
	}
	return { embedded, skipped };
}
