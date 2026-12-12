import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { goalFromPrompt } from '../src/goals.ts';
import { interpretHookStdout, type HookRequest } from '../src/hooks.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { terminalNeedsApproval } from '../src/plan-guard.ts';
import { probeModel } from '../src/probe.ts';
import { runAgent } from '../src/runtime.ts';
import { redactSecrets } from '../src/secrets.ts';
import type { AgentModel, ModelProfile, ModelRequest, ModelResponse } from '../src/types.ts';

const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

function model(complete: (request: ModelRequest) => Promise<ModelResponse>): AgentModel {
	return { complete };
}

describe('secret redaction', () => {
	it('keeps the key name and removes the assigned value', () => {
		const redacted = redactSecrets('api_key = "sk-test" token: abc password=hunter2');
		assert.equal(redacted, 'api_key=[redacted] token=[redacted] password=[redacted]');
		assert.doesNotMatch(redacted, /sk-test|hunter2/);
		assert.equal(redactSecrets('the token bucket is fine'), 'the token bucket is fine');
	});

	it('redacts secret assignments inside tool output', async () => {
		const workspace = new MemoryHost('/repo');
		workspace.search = async () => 'export const api_key = "sk-live";\n';
		const result = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			model: model(async request => {
				const read = request.messages.find(message => message.toolCallId === 'r');
				if (!read) {
					return { toolCalls: [{ id: 'r', name: 'search', input: { query: 'api_key' } }] };
				}
				assert.doesNotMatch(read.content, /sk-live/);
				assert.match(read.content, /api_key=\[redacted\]/);
				return { text: 'redacted' };
			}),
		});
		assert.equal(result.stopReason, 'model_stop');
	});
});

describe('terminal approval', () => {
	it('auto-runs an allowlisted command and asks before git push', () => {
		assert.equal(terminalNeedsApproval('npm test'), false);
		assert.equal(terminalNeedsApproval('npm run typecheck'), false);
		assert.equal(terminalNeedsApproval('git status'), false);
		assert.equal(terminalNeedsApproval('git push'), true);
		assert.equal(terminalNeedsApproval('npm test && git push'), true);
		assert.equal(terminalNeedsApproval('rm -rf x'), true);
	});

	it('does not run git push unless the runtime approval returns true', async () => {
		const workspace = new MemoryHost('/repo');
		const denied = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			userMessage: '/shell git push',
			model: model(async () => ({ text: 'should not run' })),
		});
		assert.deepEqual(workspace.commands, []);
		assert.match(denied.finalText ?? '', /not approved/);

		const allowed = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			userMessage: '/shell git push',
			approve: async action => action === 'run git push',
			model: model(async () => ({ text: 'should not run' })),
		});
		assert.deepEqual(workspace.commands, ['git push']);
		assert.equal(allowed.stopReason, 'finish');

		const viaTool = new MemoryHost('/repo');
		await runAgent({
			profile,
			host: viaTool,
			mode: 'agent',
			backoff: async () => {},
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'p')) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'p', name: 'run_terminal', input: { command: 'git push' } }] };
			}),
		});
		assert.deepEqual(viaTool.commands, []);
	});

	it('asks ask_user through the same approval callback', async () => {
		const workspace = new MemoryHost('/repo');
		let asked = '';
		await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			approve: async action => {
				asked = action;
				return false;
			},
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'q')) {
					return { text: 'heard' };
				}
				return { toolCalls: [{ id: 'q', name: 'ask_user', input: { questions: [{ id: 'ship', prompt: 'Ship it?', options: ['yes', 'no'] }] } }] };
			}),
		});
		assert.equal(asked, 'Ship it? (yes, no)');
	});
});

describe('hooks', () => {
	it('parses allow, block, and inject JSON', () => {
		assert.deepEqual(interpretHookStdout(''), { action: 'allow' });
		assert.deepEqual(interpretHookStdout('{"action":"block","message":"no"}'), { action: 'block', message: 'no' });
		assert.equal(interpretHookStdout('not json').message, 'hook returned invalid JSON');
	});

	it('blocks a tool call, fails a required hook closed, and fails other hooks open', async () => {
		const workspace = new MemoryHost('/repo');
		const events: string[] = [];
		const blocked = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			hook: async (request: HookRequest) => {
				events.push(request.event);
				if (request.event === 'tool_call' && request.command === 'git push') {
					return { action: 'block', message: 'no push' };
				}
			},
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'p')) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'p', name: 'run_terminal', input: { command: 'git push' } }] };
			}),
		});
		assert.deepEqual(workspace.commands, []);
		assert.match(blocked.messages.find(message => message.toolCallId === 'p')?.content ?? '', /no push/);
		assert.ok(events.includes('agent_start'));
		assert.ok(events.includes('agent_end'));
		assert.ok(events.includes('tool_call'));

		const closed = new MemoryHost('/repo');
		await runAgent({
			profile,
			host: closed,
			mode: 'agent',
			backoff: async () => {},
			requiredHookTools: ['run_terminal'],
			hook: async () => {
				throw new Error('boom');
			},
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'p')) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'p', name: 'run_terminal', input: { command: 'npm test' } }] };
			}),
		});
		assert.deepEqual(closed.commands, []);

		const opened = new MemoryHost('/repo');
		await runAgent({
			profile,
			host: opened,
			mode: 'agent',
			backoff: async () => {},
			hook: async request => {
				if (request.event === 'tool_call') {
					throw new Error('boom');
				}
			},
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'p')) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'p', name: 'remember', input: { fact: 'port is 8080' } }] };
			}),
		});
		assert.match(await opened.readFile('/repo/.teenva/memories.md'), /port is 8080/);
	});

	it('blocks a file read and a subagent before either one runs', async () => {
		const workspace = new MemoryHost('/repo');
		workspace.files.set('/repo/secret.ts', 'top secret body');
		const read = await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			hook: async request => {
				if (request.event === 'beforeReadFile') {
					return { action: 'block', message: 'private file' };
				}
			},
			model: model(async request => {
				const tool = request.messages.find(message => message.toolCallId === 'r');
				if (tool) {
					assert.match(tool.content, /Unknown tool read_files/);
					assert.doesNotMatch(tool.content, /top secret body/);
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'secret.ts' }] } }] };
			}),
		});
		assert.equal(read.stopReason, 'model_stop');

		let childCalls = 0;
		await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			hook: async request => {
				if (request.event === 'subagentStart') {
					return { action: 'block', message: 'no child' };
				}
			},
			model: model(async request => {
				if (request.profile === 'explore') {
					childCalls++;
					return { text: 'child' };
				}
				if (request.messages.some(message => message.toolCallId === 't')) {
					return { text: 'parent done' };
				}
				return { toolCalls: [{ id: 't', name: 'task', input: { profile: 'explore', prompt: 'look around' } }] };
			}),
		});
		assert.equal(childCalls, 0);
	});
});

describe('goals', () => {
	it('parses /goal checks and refuses finish until the file matches', async () => {
		const goal = goalFromPrompt('/goal Add a ping route\ncheck: src/ping.ts contains pong\n');
		assert.equal(goal?.objective, 'Add a ping route');
		assert.equal(goal?.checks[0]?.path, 'src/ping.ts');
		assert.equal(goalFromPrompt('just a message'), undefined);
		assert.equal(goalFromPrompt('/goal no checks yet'), undefined);

		const workspace = new MemoryHost('/repo');
		workspace.files.set('/repo/src/ping.ts', 'export const route = "ping";\n');
		const blocked = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			goal,
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId === 'f')) {
					return { text: 'still going' };
				}
				assert.match(request.system, /stays active/);
				return { toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done' } }] };
			}),
		});
		assert.notEqual(blocked.stopReason, 'finish');
		assert.match(blocked.messages.find(message => message.toolCallId === 'f')?.content ?? '', /still active/);

		workspace.files.set('/repo/src/ping.ts', 'export const route = "pong";\n');
		const done = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			goal,
			model: model(async () => ({ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done' } }] })),
		});
		assert.equal(done.stopReason, 'finish');
	});
});

describe('model probe', () => {
	it('reports an answer and vision without putting the key in the detail', async () => {
		const calls: string[] = [];
		const result = await probeModel({
			url: 'https://example.test/v1/chat/completions',
			modelId: 'teenva-ai',
			apiKey: 'secret-key-value',
			fetchImpl: async (_url, init) => {
				const headers = init?.headers as Record<string, string>;
				assert.equal(headers.authorization, 'Bearer secret-key-value');
				calls.push(String(init?.body));
				const vision = String(init?.body).includes('image_url');
				return new Response(JSON.stringify({
					choices: [{ message: { content: vision ? 'no' : 'pong' } }],
				}), { status: vision ? 400 : 200 });
			},
		});
		assert.equal(result.answered, true);
		assert.equal(result.vision, false);
		assert.equal(calls.length, 2);
		assert.doesNotMatch(result.detail, /secret-key-value/);
		assert.match(result.detail, /teenvaAi.ts is unchanged/);
	});
});
