import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createChatCompletionsModel } from '../src/chat-completions.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { ModelError } from '../src/types.ts';

const url = 'https://ai-api.teenvaai.in/api/v1/chat/completions';

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('chat completions model', () => {
	it('sends tools and replays assistant tool calls', async () => {
		const bodies: Array<Record<string, unknown>> = [];
		let call = 0;
		const model = createChatCompletionsModel({
			url,
			modelId: 'teenva-ai',
			apiKey: 'secret-key',
			vision: false,
			maxInputTokens: 128_000,
			maxOutputTokens: 16_000,
			fetchImpl: async (_input, init) => {
				bodies.push(JSON.parse(String(init?.body)));
				const headers = new Headers(init?.headers);
				assert.equal(headers.get('Authorization'), 'Bearer secret-key');
				call++;
				if (call === 1) {
					return jsonResponse(200, {
						choices: [{
							finish_reason: 'tool_calls',
							message: {
								content: '',
								tool_calls: [{ id: 'call_1', function: { name: 'read_files', arguments: '{"files":[{"path":"a.ts"}]}' } }],
							},
						}],
						usage: { prompt_tokens: 20 },
					});
				}
				return jsonResponse(200, {
					choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
					usage: { prompt_tokens: 40 },
				});
			},
		});
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'export const n = 1;\n');
		const result = await runAgent({
			model,
			host,
			profile: model.profile,
			mode: 'ask',
			userMessage: 'read a.ts',
			backoff: async () => {},
		});
		assert.equal(result.stopReason, 'model_stop');
		assert.equal(result.finalText, 'done');
		const first = bodies[0];
		assert.equal(first.model, 'teenva-ai');
		assert.equal(first.max_tokens, 16_000);
		assert.equal(bodies[1].max_tokens, 16_000);
		const tools = first.tools as Array<{ function: { name: string; description: string } }>;
		assert.ok(tools.some(tool => tool.function.name === 'search' && tool.function.description.length > 40));
		assert.equal(tools.some(tool => tool.function.name === 'read_files'), false);
		const secondMessages = bodies[1].messages as Array<Record<string, unknown>>;
		const assistant = secondMessages.find(message => message.role === 'assistant');
		assert.ok(Array.isArray(assistant?.tool_calls));
		assert.equal((secondMessages.find(message => message.role === 'tool') as { tool_call_id?: string }).tool_call_id, 'call_1');
	});

	it('classifies auth, overflow, retryable, and output-limit responses', async () => {
		const modelFor = (status: number, body: unknown) => createChatCompletionsModel({
			url,
			modelId: 'teenva-ai',
			vision: false,
			maxInputTokens: 128_000,
			maxOutputTokens: 16_000,
			fetchImpl: async () => jsonResponse(status, body),
		});
		await assert.rejects(
			() => modelFor(401, { error: 'nope' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'auth',
		);
		await assert.rejects(
			() => modelFor(400, { error: 'maximum context length exceeded' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'overflow',
		);
		await assert.rejects(
			() => modelFor(400, { error: 'the model context size was exceeded' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'overflow',
		);
		await assert.rejects(
			() => modelFor(400, { detail: 'request (140000 tokens) exceeds the available context size (131072 tokens), try increasing it' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'overflow',
		);
		await assert.rejects(
			() => modelFor(413, { detail: 'the input length exceeds the context length' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'overflow',
		);
		await assert.rejects(
			() => modelFor(503, { error: 'unavailable' }).complete(emptyRequest()),
			(error: unknown) => error instanceof ModelError && error.kind === 'retryable',
		);
		const limited = await modelFor(200, {
			choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
		}).complete(emptyRequest());
		assert.equal(limited.hitOutputLimit, true);
	});

	it('sends the profile output cap, and a shorter cap for a summary', async () => {
		const bodies: Array<Record<string, unknown>> = [];
		const model = createChatCompletionsModel({
			url,
			modelId: 'other-model',
			vision: false,
			maxInputTokens: 131_072,
			maxOutputTokens: 16_000,
			fetchImpl: async (_input, init) => {
				bodies.push(JSON.parse(String(init?.body)));
				return jsonResponse(200, { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
			},
		});
		await model.complete(emptyRequest());
		await model.complete({ ...emptyRequest(), purpose: 'summarize', maxOutputTokens: 2048 });
		assert.equal(bodies[0].model, 'other-model');
		assert.equal(bodies[0].max_tokens, 16_000);
		assert.deepEqual(bodies[0].metadata, { client: 'teenva-coder' });
		assert.ok(Array.isArray(bodies[0].tools));
		assert.equal(bodies[1].max_tokens, 2048);
		assert.equal(bodies[1].tools, undefined);
		assert.deepEqual(bodies[1].metadata, { client: 'teenva-coder', task: 'context_compaction' });
	});
});

function emptyRequest() {
	return { system: 'You are Teenva AI.', messages: [], tools: [], modelId: 'teenva-ai', profile: 'parent' as const };
}
