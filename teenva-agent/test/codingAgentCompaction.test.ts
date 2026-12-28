import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compactionBudget, estimateTokens, INPUT_WINDOW } from '../src/compaction.ts';
import type { Message } from '../src/types.ts';
import {
	CODING_AGENT_SUMMARY_MAX_TOKENS,
	codingAgentMessagesToSummarize,
	codingAgentPartition,
	codingAgentShouldCompact,
	codingAgentTailTokens,
	workspaceSnapshotFromMessages,
} from '../../extensions/teenva-agent/src/extension/teenvaAgent/codingAgentCompaction.ts';

describe('coding agent compaction budget', () => {
	const budget = compactionBudget(INPUT_WINDOW);

	it('compacts once the estimate crosses 70% of the server window', () => {
		assert.equal(INPUT_WINDOW, 65_536);
		assert.equal(budget, Math.floor(65_536 * 0.7));
		assert.equal(compactionBudget(1_000_000), budget);
		assert.equal(codingAgentShouldCompact(budget), false);
		assert.equal(codingAgentShouldCompact(budget + 1), true);
		assert.equal(CODING_AGENT_SUMMARY_MAX_TOKENS, 5_000);
	});

	it('shrinks the verbatim tail from 12000 to 4000 to 0', () => {
		assert.equal(codingAgentTailTokens(0), 12_000);
		assert.equal(codingAgentTailTokens(1), 4_000);
		assert.equal(codingAgentTailTokens(2), 0);
		assert.equal(codingAgentTailTokens(9), 0);
	});

	it('keeps the latest real user message when the tail budget is zero', () => {
		const messages: Message[] = [
			{ role: 'user', content: 'OLD_TOPIC' },
			{ role: 'assistant', content: 'ack' },
			{ role: 'user', content: 'LATEST_REQUEST' },
		];
		const { head, tail } = codingAgentPartition(messages, 2);
		assert.equal(tail.at(-1)?.content, 'LATEST_REQUEST');
		assert.ok(head.some(message => message.content === 'OLD_TOPIC'));
		assert.equal(tail.some(message => message.content === 'LATEST_REQUEST'), true);
	});

	it('summarizes the head and still quotes the latest user message over the budget', () => {
		const huge = 'H'.repeat(200_000);
		const messages: Message[] = [
			{ role: 'user', content: 'OLD_TOPIC' },
			{ role: 'assistant', content: huge },
			{ role: 'user', content: 'LATEST_REQUEST' },
		];
		assert.equal(codingAgentShouldCompact(estimateTokens(messages)), true);
		const source = codingAgentMessagesToSummarize(messages);
		assert.ok(source.some(message => message.content === 'OLD_TOPIC'));
		assert.ok(source.some(message => message.content === 'LATEST_REQUEST'));
	});

	it('leaves a short transcript whole', () => {
		const messages: Message[] = [
			{ role: 'user', content: 'fix the test' },
			{ role: 'assistant', content: 'done' },
		];
		assert.equal(codingAgentShouldCompact(estimateTokens(messages)), false);
		assert.equal(codingAgentMessagesToSummarize(messages), messages);
	});

	it('keeps the latest checklist and the files an edit tool named', () => {
		const snapshot = workspaceSnapshotFromMessages([
			{
				role: 'assistant',
				content: '',
				toolCalls: [{
					id: '1',
					name: 'todo_write',
					input: { todos: [{ id: 'a', content: 'old', status: 'pending' }] },
				}],
			},
			{
				role: 'assistant',
				content: '',
				toolCalls: [
					{
						id: '2',
						name: 'manage_todo_list',
						input: { todoList: [{ id: 2, title: 'write the file', status: 'in-progress' }] },
					},
					{
						id: '3',
						name: 'replace_string_in_file',
						input: { filePath: 'src/app.ts' },
					},
					{
						id: '4',
						name: 'apply_patch',
						input: { patch: '*** Update File: src/app.ts\n*** Add File: src/new.ts\n' },
					},
				],
			},
		]);
		assert.deepEqual(snapshot.todos, [{ id: '2', status: 'in-progress', content: 'write the file' }]);
		assert.deepEqual(snapshot.filesWritten, ['src/app.ts', 'src/new.ts']);
		assert.deepEqual(snapshot.filesTouched, ['src/app.ts', 'src/new.ts']);
	});
});
