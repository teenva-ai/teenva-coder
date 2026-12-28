import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { buildSystemPrompt, CUSTOM_AGENT_CAP, customAgentBlock, SYSTEM_PROMPT } from '../src/prompt.ts';
import { runAgent } from '../src/runtime.ts';
import type { AgentModel, ModelRequest, ModelResponse, RunOptions, RunResult, TeenvaHost } from '../src/types.ts';

const KEPT = ['read_cached_output', 'ask_user', 'load_skill', 'todo_write', 'finish'];

/** Runs the loop with fixed replies and records every request. */
async function record(options: Partial<RunOptions>, replies: ModelResponse[] = [{ text: 'done' }]): Promise<{ requests: ModelRequest[]; result: RunResult; text: string }> {
	const requests: ModelRequest[] = [];
	const model: AgentModel = {
		async complete(request): Promise<ModelResponse> {
			requests.push(request);
			return replies[Math.min(requests.length - 1, replies.length - 1)];
		},
	};
	const result = await runAgent({
		profile: { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 },
		mode: 'agent',
		backoff: async () => { },
		harnessTools: true,
		userMessage: 'where is the session created',
		host: new MemoryHost('/repo'),
		...options,
		model,
	});
	return { requests, result, text: result.messages.map(message => message.content).join('\n') };
}

const names = (request: ModelRequest) => request.tools.map(tool => tool.name);

describe('custom agent', () => {
	it('adds its instructions after the base rules and before the rules of the project', () => {
		const prompt = buildSystemPrompt({ maxOutputTokens: 32_000, rules: ['RULE_TEXT'], skillCatalog: '', customAgent: { name: 'Doc writer', instructions: 'Write docs only.' } });
		assert.ok(prompt.startsWith(SYSTEM_PROMPT));
		const at = prompt.indexOf('# Custom agent: Doc writer');
		assert.ok(at >= SYSTEM_PROMPT.length);
		assert.ok(prompt.indexOf('Write docs only.') > at);
		assert.ok(prompt.indexOf('RULE_TEXT') > prompt.indexOf('Write docs only.'));
		assert.match(prompt, /cannot switch off approvals/);
	});

	it('cuts long instructions', () => {
		const block = customAgentBlock({ name: 'a', instructions: 'x'.repeat(CUSTOM_AGENT_CAP + 500) }) ?? '';
		assert.match(block, /instructions cut at 24000 characters/);
		assert.ok(!block.includes('x'.repeat(CUSTOM_AGENT_CAP + 1)));
	});

	it('changes nothing without an agent, or with one that has no instructions and no tool list', async () => {
		const input = { maxOutputTokens: 16_000, rules: ['R'], skillCatalog: '- s: d' };
		assert.equal(buildSystemPrompt({ ...input, customAgent: undefined }), buildSystemPrompt(input));
		const plain = await record({});
		const empty = await record({ customAgent: { name: 'empty', instructions: '  ' } });
		assert.doesNotMatch(plain.requests[0].system, /Custom agent/);
		assert.equal(empty.requests[0].system, plain.requests[0].system);
		assert.deepEqual(empty.requests[0].tools, plain.requests[0].tools);
	});

	it('keeps the same system prompt for every turn', async () => {
		const { requests } = await record(
			{ customAgent: { name: 'reader', instructions: 'Read first.' } },
			[{ toolCalls: [{ id: '1', name: 'search', input: { query: 'session' } }] }, { text: 'done' }],
		);
		assert.ok(requests.length > 1);
		assert.match(requests[0].system, /# Custom agent: reader/);
		assert.equal(requests[1].system, requests[0].system);
	});

	it('offers only the listed tools and the ones the loop needs', async () => {
		const { requests } = await record({ customAgent: { name: 'reader', instructions: 'Read.', tools: ['search', 'web_search'] } });
		assert.deepEqual(names(requests[0]).sort(), ['search', 'web_search', ...KEPT].sort());
	});

	it('keeps read_files when edit is listed', async () => {
		const { requests } = await record({ customAgent: { name: 'editor', instructions: '', tools: ['edit'] } });
		assert.deepEqual(names(requests[0]).sort(), ['edit', 'read_files', ...KEPT].sort());
	});

	it('limits MCP tools too', async () => {
		const host: TeenvaHost = new MemoryHost('/repo');
		const called: string[] = [];
		host.listMcpTools = async () => ['docs_search', 'docs_delete'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
		host.callMcpTool = async name => {
			called.push(name);
			return { output: `${name} ran` };
		};
		const { requests, text } = await record(
			{ host, approve: async () => true, customAgent: { name: 'docs', instructions: '', tools: ['docs_search'] } },
			[
				{ toolCalls: [{ id: '1', name: 'docs_delete', input: {} }] },
				{ toolCalls: [{ id: '2', name: 'docs_search', input: {} }] },
				{ text: 'done' },
			],
		);
		assert.ok(names(requests[0]).includes('docs_search'));
		assert.ok(!names(requests[0]).includes('docs_delete'));
		assert.deepEqual(called, ['docs_search']);
		assert.match(text, /docs_delete is not available/);
	});

	it('refuses a call to a tool that is not listed', async () => {
		const host = new MemoryHost('/repo');
		const { text } = await record(
			{ host, approve: async () => true, customAgent: { name: 'reader', instructions: '', tools: ['search'] } },
			[{ toolCalls: [{ id: '1', name: 'run_terminal', input: { command: 'touch a' } }] }, { text: 'done' }],
		);
		assert.deepEqual(host.commands, []);
		assert.match(text, /run_terminal is not available: the custom agent reader does not list this tool/);
	});

	it('never gives more than the mode allows', async () => {
		const tools = ['search', 'edit', 'delete_file', 'run_terminal', 'git_commit'];
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'keep');
		const plan = await record(
			{ host, mode: 'plan', approve: async () => true, customAgent: { name: 'all', instructions: '', tools } },
			[
				{ toolCalls: [{ id: '1', name: 'delete_file', input: { path: 'a.ts' } }] },
				{ toolCalls: [{ id: '2', name: 'run_terminal', input: { command: 'rm -rf a.ts' } }] },
				{ text: 'done' },
			],
		);
		assert.ok(names(plan.requests[0]).includes('present_plan'));
		assert.ok(!names(plan.requests[0]).some(name => ['edit', 'delete_file', 'git_commit', 'finish'].includes(name)));
		assert.equal(host.files.get('/repo/a.ts'), 'keep');
		assert.deepEqual(host.commands, []);

		const ask = await record({ mode: 'ask', customAgent: { name: 'all', instructions: '', tools } });
		assert.ok(!names(ask.requests[0]).some(name => ['edit', 'delete_file', 'git_commit', 'run_terminal'].includes(name)));
	});

	it('gives sub-agents the tool limit but not the instructions', async () => {
		const { requests } = await record(
			{ customAgent: { name: 'lead', instructions: 'PARENT_ONLY', tools: ['task', 'search'] } },
			[
				{ toolCalls: [{ id: '1', name: 'task', input: { profile: 'explore', prompt: 'find it' } }] },
				{ text: 'done' },
			],
		);
		const child = requests.find(request => request.profile === 'explore');
		assert.ok(child);
		assert.doesNotMatch(child.system, /PARENT_ONLY|Custom agent/);
		assert.deepEqual(names(child).sort(), ['read_cached_output', 'search']);
	});

	it('works together with skills and path rules from outside', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/src/a.ts', 'export const a = 1;\n');
		const { text } = await record(
			{
				host,
				customAgent: { name: 'reader', instructions: 'Read.', tools: ['read_files'] },
				skills: [
					{ name: 'ship', description: 'first', body: 'FIRST_BODY', userInvokedOnly: true },
					{ name: 'ship', description: 'second', body: 'SECOND_BODY' },
				],
				invokedSkills: ['ship'],
				globRules: [{ source: 'ts.md', globs: ['**/*.ts'], body: 'TS_RULE' }],
			},
			[
				{ toolCalls: [{ id: '1', name: 'load_skill', input: { name: 'ship' } }] },
				{ toolCalls: [{ id: '2', name: 'read_files', input: { files: [{ path: 'src/a.ts' }] } }] },
				{ text: 'done' },
			],
		);
		assert.match(text, /FIRST_BODY/);
		assert.doesNotMatch(text, /SECOND_BODY/);
		assert.match(text, /TS_RULE/);
	});
});
