import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { estimateTokens, fallbackSummary, parseCompactCommand, parseSessionLog, partitionTranscript, serializeSessionLog } from '../src/compaction.ts';
import type { Message } from '../src/types.ts';

describe('context estimate', () => {
	it('counts tool-call arguments at two characters per token', () => {
		const messages: Message[] = [{
			role: 'assistant',
			content: '',
			toolCalls: [{ id: '1', name: 'read_files', input: { files: [{ path: 'a.ts' }] } }],
		}];
		const withCalls = estimateTokens(messages, '');
		const without = estimateTokens([{ role: 'assistant', content: '' }], '');
		assert.ok(withCalls > without);
		assert.equal(estimateTokens([{ role: 'user', content: 'abcd' }], ''), 2);
	});
});

describe('transcript partition', () => {
	it('keeps a tool call with its results and summarizes older tool output', () => {
		const huge = 'H'.repeat(40_000);
		const messages: Message[] = [
			{ role: 'user', content: 'LATEST_REQUEST' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'read_files', input: { files: [{ path: 'a.ts' }] } }] },
			{ role: 'tool', name: 'read_files', toolCallId: 't', content: huge },
		];
		const { head, tail } = partitionTranscript(messages, 1000);
		assert.equal(head.length, 2);
		assert.equal(head[1].toolCallId, 't');
		assert.equal(tail.length, 1);
		assert.equal(tail[0].content, 'LATEST_REQUEST');
	});

	it('keeps the latest user message when the tail budget is zero', () => {
		const messages: Message[] = [
			{ role: 'user', content: 'OLD_TOPIC' },
			{ role: 'assistant', content: 'ack' },
			{ role: 'user', content: '/compact done' },
		];
		const { head, tail } = partitionTranscript(messages, 0);
		assert.match(head.map(message => message.content).join('\n'), /OLD_TOPIC/);
		assert.deepEqual(tail.map(message => message.content), ['/compact done']);
	});
});

describe('compact command and history file', () => {
	it('parses /compact and compact: with a fold flag', () => {
		assert.equal(parseCompactCommand('please compact this'), undefined);
		assert.deepEqual(parseCompactCommand('/compact auth bug'), { focus: 'auth bug', fold: false });
		assert.equal(parseCompactCommand('/compact done auth bug')?.fold, true);
		assert.equal(parseCompactCommand('compact: fold the tail')?.fold, true);
	});

	it('round-trips tool calls and keeps a fallback summary of the request', () => {
		const messages: Message[] = [
			{ role: 'user', content: 'OLD_TOPIC' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts' } }] },
			{ role: 'tool', name: 'edit', toolCallId: 'e', content: 'wrote a.ts' },
		];
		const restored = parseSessionLog(serializeSessionLog(messages));
		assert.equal(restored[1].toolCalls?.[0].name, 'edit');
		assert.match(fallbackSummary(messages), /OLD_TOPIC/);
		assert.match(fallbackSummary(messages), /a\.ts — edit/);
	});
});

import { compactionFacts, contextTokens, scoreCompaction } from '../src/compaction.ts';

test('contextTokens uses the provider count for the covered prefix and estimates only the new messages', () => {
	const messages = [
		{ role: 'user' as const, content: 'x'.repeat(2000) },
		{ role: 'assistant' as const, content: 'y'.repeat(2000) },
		{ role: 'user' as const, content: 'z'.repeat(400) },
	];
	// Estimate alone is (4400 / 2) = 2200 tokens. The provider said the first two messages were 900 tokens.
	assert.equal(contextTokens(messages, '', undefined), 2200);
	assert.equal(contextTokens(messages, '', { tokens: 900, messageCount: 2 }), 900 + 200);
});

test('contextTokens falls back to the estimate after the history shrank or without a report', () => {
	const messages = [{ role: 'user' as const, content: 'x'.repeat(200) }];
	assert.equal(contextTokens(messages, '', { tokens: 5000, messageCount: 9 }), 100);
	assert.equal(contextTokens(messages, '', { tokens: 0, messageCount: 1 }), 100);
});

test('a compaction summary is scored on the paths and errors it keeps', () => {
	const messages = [
		{ role: 'user' as const, content: 'Fix the failing test in src/app/main.ts please' },
		{ role: 'assistant' as const, content: '', toolCalls: [{ id: '1', name: 'read_file', input: { path: 'src/app/util.ts' } }] },
		{ role: 'tool' as const, content: 'ok\nTypeError: x is not a function\n    at src/app/util.ts:4', toolCallId: '1' },
	];
	const facts = compactionFacts(messages);
	assert.ok(facts.paths.includes('src/app/main.ts'));
	assert.ok(facts.paths.includes('src/app/util.ts'));
	assert.deepEqual(facts.errors.length, 1);
	const good = scoreCompaction(facts, 'Editing src/app/main.ts and src/app/util.ts. TypeError: x is not a function at src/app/util.ts:4');
	assert.equal(good.score, 1);
	const bad = scoreCompaction(facts, 'Working on src/app/main.ts');
	assert.ok(bad.score < 0.5);
	assert.deepEqual(bad.missingPaths, ['src/app/util.ts']);
	assert.equal(bad.missingErrors.length, 1);
	assert.equal(scoreCompaction({ paths: [], errors: [] }, '').score, 1);
});

describe('results the model has not read yet', () => {
	const turn = (size: number): Message[] => [
		{ role: 'user', content: 'REQUEST' },
		{ role: 'assistant', content: '', toolCalls: [{ id: 'old', name: 'read_files', input: {} }] },
		{ role: 'tool', content: 'o'.repeat(40_000), toolCallId: 'old' },
		{ role: 'assistant', content: '', toolCalls: [{ id: 'new', name: 'read_files', input: {} }] },
		{ role: 'tool', content: 'n'.repeat(size), toolCallId: 'new' },
	];
	const kept = (size: number, tail: number) => partitionTranscript(turn(size), tail).tail.some(message => message.toolCallId === 'new');

	it('stay beside the summary when they are larger than the tail, up to a limit', () => {
		assert.equal(kept(30_000, 12_000), true);
		assert.equal(kept(60_000, 12_000), false);
		assert.equal(kept(30_000, 4_000), false);
	});
});
