import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
