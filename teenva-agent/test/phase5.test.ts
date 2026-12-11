import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimSession, releaseSession } from '../src/isolation.ts';
import { appendMemory, MEMORY_LINE_CAP } from '../src/memories.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { SteerQueue } from '../src/steer.ts';
import { SubagentRegistry } from '../src/subagents.ts';
import type { AgentModel, ModelProfile, ModelRequest } from '../src/types.ts';

const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

function model(complete: AgentModel['complete']): AgentModel {
	return { complete };
}

describe('phase 5 isolation', () => {
	it('refuses a second writer on the same worktree', async () => {
		const root = '/repo-phase5-lock';
		claimSession(root, 'other-session');
		try {
			const result = await runAgent({
				profile,
				host: new MemoryHost(root),
				mode: 'ask',
				backoff: async () => {},
				userMessage: 'hello',
				model: model(async () => ({ text: 'should not run' })),
			});
			assert.equal(result.stopReason, 'error');
			assert.match(result.stopDetail ?? '', /already writing/);
		} finally {
			releaseSession(root, 'other-session');
		}
	});

	it('runs two attempts in two worktrees and leaves the parent tree unchanged', async () => {
		const workspace = new MemoryHost('/repo-phase5-best');
		workspace.files.set('/repo-phase5-best/keep.ts', 'parent');
		const result = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			userMessage: 'try two ways',
			model: model(async request => {
				if (request.profile === 'parent' && request.messages.some(message => message.role === 'user' && message.content.startsWith('try two ways'))) {
					const attempted = request.messages.some(message => message.toolCallId === 'b');
					if (!attempted) {
						return { toolCalls: [{ id: 'b', name: 'best_of_n', input: { prompt: 'add a note', n: 2 } }] };
					}
					return { text: 'compared' };
				}
				const attempt = request.messages.some(message => message.content.includes('Attempt 1')) ? 'one' : 'two';
				const edited = request.messages.some(message => message.toolCallId);
				if (!edited) {
					return { toolCalls: [{ id: 'e', name: 'edit', input: { path: 'note.txt', replacements: [{ old: '', new: attempt }] } }] };
				}
				return { text: `wrote-${attempt}` };
			}),
		});
		assert.equal(workspace.files.get('/repo-phase5-best/keep.ts'), 'parent');
		assert.equal(workspace.files.has('/repo-phase5-best/note.txt'), false);
		const body = result.messages.map(message => message.content).join('\n');
		assert.match(body, /\/repo-phase5-best-wt-1/);
		assert.match(body, /\/repo-phase5-best-wt-2/);
		assert.match(body, /wrote-one/);
		assert.match(body, /wrote-two/);

		const blocked = new MemoryHost('/repo-phase5-bare');
		Object.defineProperty(blocked, 'createWorktree', { value: undefined });
		const refused = await runAgent({
			profile,
			host: blocked,
			mode: 'agent',
			backoff: async () => {},
			userMessage: 'compare',
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'b', name: 'best_of_n', input: { prompt: 'add a note', n: 2 } }] };
			}),
		});
		assert.match(refused.messages.map(message => message.content).join('\n'), /create a worktree/);
	});

	it('interrupts a background subagent before it calls the model and resumes without the parent transcript', async () => {
		const registry = new SubagentRegistry();
		const workspace = new MemoryHost('/repo-phase5-sub');
		workspace.files.set('/repo-phase5-sub/session.ts', 'export function createSession() { return 1 }\n');
		let exploreCalls = 0;
		const interrupted = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			subagents: registry,
			userMessage: 'PARENT_SECRET find the session',
			model: model(async request => {
				if (request.profile === 'explore') {
					exploreCalls += 1;
					return { text: 'should not run' };
				}
				if (!request.messages.some(message => message.toolCallId)) {
					return {
						toolCalls: [
							{ id: 't', name: 'task', input: { profile: 'explore', prompt: 'find the session function', background: true } },
							{ id: 'i', name: 'interrupt_task', input: { id: 'sub-1' } },
						],
					};
				}
				return { text: 'stopped' };
			}),
		});
		assert.match(interrupted.messages.map(message => message.content).join('\n'), /Interrupted sub-1/);
		const child = await registry.get('sub-1')?.done;
		assert.equal(child?.stopReason, 'aborted');
		assert.equal(exploreCalls, 0);

		const resumed = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			subagents: registry,
			userMessage: 'PARENT_SECRET continue',
			model: model(async request => {
				if (request.profile === 'explore') {
					const blob = JSON.stringify(request.messages);
					assert.doesNotMatch(blob, /PARENT_SECRET/);
					assert.match(blob, /name the function/);
					return { text: 'createSession' };
				}
				if (!request.messages.some(message => message.toolCallId)) {
					return { toolCalls: [{ id: 'r', name: 'resume_task', input: { id: 'sub-1', prompt: 'name the function' } }] };
				}
				return { text: 'thanks' };
			}),
		});
		assert.match(resumed.messages.map(message => message.content).join('\n'), /createSession/);
	});

	it('delivers a steered note after the current tool and stores one memory', async () => {
		const queue = new SteerQueue();
		queue.enqueue('later');
		queue.enqueue('sooner');
		queue.move(1, 0);
		assert.deepEqual(queue.pending(), ['sooner', 'later']);
		queue.drain();
		queue.drain();

		const workspace = new MemoryHost('/repo-phase5-steer');
		workspace.files.set('/repo-phase5-steer/a.ts', 'export const port = 1\n');
		const steered = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			steer: queue,
			userMessage: 'read the port',
			model: model(async request => {
				if (request.messages.some(message => message.role === 'user' && message.content === 'use port 8787')) {
					return { text: 'ported' };
				}
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'still reading' };
				}
				queue.enqueue('use port 8787');
				return { toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'a.ts' }] } }] };
			}),
		});
		assert.match(steered.messages.map(message => message.content).join('\n'), /use port 8787/);
		assert.match(steered.finalText ?? '', /ported/);

		let sawMemory = false;
		const remembered = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			userMessage: 'remember the port',
			model: model(async (request: ModelRequest) => {
				if (request.system.includes('port 8787')) {
					sawMemory = true;
				}
				if (request.messages.some(message => message.toolCallId === 'bad')) {
					return { text: 'rejected' };
				}
				if (request.messages.some(message => message.toolCallId === 'm')) {
					return { toolCalls: [{ id: 'bad', name: 'remember', input: { fact: '- [ ] ship the port' } }] };
				}
				return { toolCalls: [{ id: 'm', name: 'remember', input: { fact: 'the api listens on port 8787' } }] };
			}),
		});
		assert.match(workspace.files.get('/repo-phase5-steer/.teenva/memories.md') ?? '', /the api listens on port 8787/);
		assert.doesNotMatch(workspace.files.get('/repo-phase5-steer/.teenva/memories.md') ?? '', /ship the port/);
		assert.match(remembered.messages.map(message => message.content).join('\n'), /Remembered: the api listens on port 8787/);
		assert.match(remembered.messages.map(message => message.content).join('\n'), /todo_write/);
		assert.equal(sawMemory, true);
		const full = appendMemory(`${'line\n'.repeat(MEMORY_LINE_CAP)}`, 'one more');
		assert.equal('error' in full, true);
	});
});
