import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatCompletionsModel } from '../src/chat-completions.ts';
import { ReasoningFlow, reasoningForStep, type ReasoningFlowState } from '../src/reasoning-flow.ts';
import { VerificationTracker } from '../src/verification.ts';

const base: ReasoningFlowState = { firstRound: false, smallTask: true, nudged: false, toolFailed: false, checkFailed: false, routineRound: false, changedFiles: 1 };

test('thinks where something has to be worked out', () => {
	assert.equal(reasoningForStep({ ...base, firstRound: true, smallTask: false }), 'on');
	assert.equal(reasoningForStep({ ...base, nudged: true, routineRound: true }), 'on');
	assert.equal(reasoningForStep({ ...base, toolFailed: true, routineRound: true }), 'on');
	assert.equal(reasoningForStep({ ...base, checkFailed: true, routineRound: true }), 'on');
	assert.equal(reasoningForStep({ ...base, changedFiles: 3, routineRound: true }), 'on');
});

test('is off only after a routine round of a small task, and unset when the state is unclear', () => {
	assert.equal(reasoningForStep({ ...base, routineRound: true }), 'off');
	assert.equal(reasoningForStep({ ...base, smallTask: false, routineRound: true }), undefined);
	assert.equal(reasoningForStep(base), undefined);
	assert.equal(reasoningForStep({ ...base, firstRound: true }), undefined);
});

test('follows the rounds of a turn', () => {
	const flow = new ReasoningFlow();
	const tracker = new VerificationTracker();
	const next = (nudged = false) => flow.next({ prompt: 'Fix the typo in a.ts', modeName: 'agent', nudged, tracker });
	assert.equal(next(), undefined);
	flow.noteTool(false, false);
	assert.equal(next(), undefined, 'after a read the model decides what to change');
	flow.noteTool(true, false);
	assert.equal(next(), 'off');
	flow.noteTool(true, true);
	assert.equal(next(), 'on');
	assert.equal(next(), undefined, 'the failure belongs to the round before');
	assert.equal(next(true), 'on');
});

test('the model client reads the reasoning, sends it back and sends the choice', async () => {
	let body: { messages: Array<Record<string, unknown>>; metadata: Record<string, unknown> } | undefined;
	const model = createChatCompletionsModel({
		url: 'http://x', modelId: 'teenva-ai', vision: false, maxInputTokens: 1000, maxOutputTokens: 100,
		fetchImpl: async (_url, init) => {
			body = JSON.parse(String(init?.body));
			return new Response('data: {"choices":[{"delta":{"reasoning_content":"why "}}]}\n\ndata: {"choices":[{"delta":{"reasoning_content":"so"}}]}\n\ndata: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
		},
	});
	const request = { system: 's', tools: [], modelId: 'teenva-ai', profile: 'parent' as const };
	const reply = await model.complete({ ...request, reasoning: 'off', messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', reasoning: 'because' }] });
	assert.equal(reply.reasoning, 'why so');
	assert.equal(reply.text, 'ok');
	assert.equal(body?.messages[2]?.reasoning_content, 'because');
	assert.equal(body?.metadata.reasoning, 'off');
	await model.complete({ ...request, messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }] });
	assert.equal('reasoning_content' in body!.messages[2]!, false);
	assert.equal('reasoning' in body!.metadata, false);
});
