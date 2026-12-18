import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_MODEL_LIMITS, fetchModelLimits, modelLimitsUrl, parseModelLimits, resolveModelLimits } from '../src/model-limits.ts';

const served = { version: 1, model: 'teenva-ai', context_window: 131072, max_input_tokens: 128000, max_output_tokens: 16000 };

describe('model limits', () => {
	it('derives the limits url from the chat url', () => {
		assert.equal(modelLimitsUrl('https://ai-api.teenvaai.in/api/v1/chat/completions'), 'https://ai-api.teenvaai.in/api/v1/agent-tools/model-limits');
		assert.equal(modelLimitsUrl('http://localhost:8080/api/v1/chat/completions/'), 'http://localhost:8080/api/v1/agent-tools/model-limits');
		assert.equal(modelLimitsUrl('https://example.com/v1/responses'), undefined);
	});

	it('parses only complete whole-number limits', () => {
		assert.deepEqual(parseModelLimits(served), { contextWindow: 131072, maxInputTokens: 128000, maxOutputTokens: 16000 });
		assert.equal(parseModelLimits({ ...served, max_output_tokens: 'x' }), undefined);
		assert.equal(parseModelLimits({ context_window: 1 }), undefined);
		assert.equal(parseModelLimits(null), undefined);
	});

	it('fetches from the server and gives up quietly', async () => {
		const ok = (async () => new Response(JSON.stringify(served), { status: 200 })) as unknown as typeof fetch;
		assert.equal((await fetchModelLimits('http://h/api/v1/chat/completions', ok))?.contextWindow, 131072);
		const down = (async () => { throw new Error('refused'); }) as unknown as typeof fetch;
		assert.equal(await fetchModelLimits('http://h/api/v1/chat/completions', down), undefined);
		const notFound = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
		assert.equal(await fetchModelLimits('http://h/api/v1/chat/completions', notFound), undefined);
	});

	it('follows the server, falls back to defaults, and lets a setting only lower the window', () => {
		assert.deepEqual(resolveModelLimits(undefined), DEFAULT_MODEL_LIMITS);
		const server = parseModelLimits(served)!;
		assert.deepEqual(resolveModelLimits(server, 0), server);
		assert.deepEqual(resolveModelLimits(server, 65_536), { contextWindow: 65_536, maxOutputTokens: 16_000, maxInputTokens: 49_536 });
		assert.equal(resolveModelLimits(server, 1_000_000).contextWindow, 131_072);
		assert.equal(resolveModelLimits(server, 1_000_000).maxInputTokens, 128_000);
		assert.equal(resolveModelLimits(server, 8_000).maxInputTokens, 4_096);
	});
});
