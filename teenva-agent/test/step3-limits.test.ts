import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IDENTICAL_READ_LIMIT, READ_SEARCH_PER_REPLY, THINKING_CAP_CHARS, identicalReadSearch, isReadOrSearchTool, overThinkingCap, readSearchOverflow, replyCapKind } from '../src/reply-limits.ts';
import { subagentHandoff, subagentHandoffText, subagentMemoryKey, subagentTaskFallback } from '../src/subagent-memory.ts';

describe('reply limits', () => {
	it('stops after 4 identical read or search calls in one reply', () => {
		const same = { name: 'read_file', input: { path: 'a.ts' } };
		assert.equal(identicalReadSearch([same, same, same]), undefined);
		assert.equal(identicalReadSearch([same, same, same, same])?.times, IDENTICAL_READ_LIMIT);
		assert.equal(identicalReadSearch([
			{ name: 'create_file', input: { content: 'x'.repeat(40) } },
			{ name: 'create_file', input: { content: 'x'.repeat(40) } },
			{ name: 'create_file', input: { content: 'x'.repeat(40) } },
			{ name: 'create_file', input: { content: 'x'.repeat(40) } },
		]), undefined);
	});

	it('runs at most 12 read and search calls from one reply', () => {
		const calls = Array.from({ length: READ_SEARCH_PER_REPLY + 2 }, (_, i) => ({ name: i % 2 ? 'grep_search' : 'read_file' }));
		assert.equal(readSearchOverflow(calls), 2);
		assert.equal(isReadOrSearchTool('replace_string_in_file'), false);
	});

	it('caps thinking for Ask and research subagents, and only read input in Agent mode', () => {
		assert.equal(replyCapKind({ mode: 'Ask' }), 'thinking');
		assert.equal(replyCapKind({ mode: 'Agent', role: 'subagent' }), 'thinking');
		assert.equal(replyCapKind({ mode: 'Agent', role: 'subagent', subAgentName: 'reviewer' }), 'read-input');
		assert.equal(replyCapKind({ mode: 'Agent' }), 'read-input');
		assert.equal(overThinkingCap(THINKING_CAP_CHARS), true);
		assert.equal(overThinkingCap(THINKING_CAP_CHARS - 1), false);
	});
});

describe('subagent memory handoff', () => {
	it('keeps each subagent under its own key and marks handed-over reads as cleared', () => {
		assert.equal(subagentMemoryKey('chat', 'inv'), 'chat::sub::inv');
		const handoff = subagentHandoff({
			findings: [{ text: 'shipOrder issues stock', path: 'src/shipments.ts', step: 1 }],
			reads: [{ path: 'src/shipments.ts', ranges: [[1, 20]], hash: 'h', step: 1, callId: 'r1', focused: true }],
		});
		assert.ok(handoff);
		assert.match(subagentHandoffText(handoff!), /cleared/);
		assert.match(subagentTaskFallback(handoff, 'tools'), /shipOrder issues stock/);
		assert.equal(subagentTaskFallback(undefined, 'tools'), 'tools');
	});
});
