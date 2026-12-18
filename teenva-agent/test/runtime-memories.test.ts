import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import type { ModelClient, ModelRequest, ModelResponse } from '../src/types.ts';

const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
const OFF = { review: false, requirements: false, verify: false, readBeforeEdit: false, referencesBeforeChange: false };

// 400 filler memories (over the 200-line cap) with one relevant line placed last.
const memories = [
	...Array.from({ length: 400 }, (_, index) => `- filler note ${index} about unrelated topic number ${index}`),
	'- the invoice exporter lives in billing/exporter.ts and must keep CSV headers stable',
].join('\n');

async function systemFor(userMessage: string): Promise<string> {
	const seen: string[] = [];
	const model = {
		async complete(request: ModelRequest): Promise<ModelResponse> {
			seen.push(request.system);
			return { text: 'done', toolCalls: [] } as ModelResponse;
		},
	} as ModelClient;
	const host = new MemoryHost('/work');
	host.files.set('/work/.teenva/memories.md', memories);
	await runAgent({ profile, host, mode: 'agent', userMessage, model, backoff: async () => {}, harnessTools: true, approve: async () => true, maxTurns: 1, guards: OFF });
	return seen[0] ?? '';
}

describe('standalone runtime memory ranking (6.10.F3)', () => {
	it('keeps a relevant memory that the first-200-lines cut would drop', async () => {
		const system = await systemFor('Change the invoice exporter CSV headers in billing/exporter.ts');
		assert.match(system, /invoice exporter lives in billing\/exporter\.ts/);
	});

	it('does not keep it when ranking is off', async () => {
		const prior = process.env.TEENVA_MEMORY_RANK;
		process.env.TEENVA_MEMORY_RANK = '0';
		try {
			const system = await systemFor('Change the invoice exporter CSV headers in billing/exporter.ts');
			assert.doesNotMatch(system, /invoice exporter lives in billing\/exporter\.ts/);
		} finally {
			if (prior === undefined) { delete process.env.TEENVA_MEMORY_RANK; } else { process.env.TEENVA_MEMORY_RANK = prior; }
		}
	});
});
