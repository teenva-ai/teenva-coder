import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { agentModeFromChatMode, codingAgentMetadata, isTeenvaModelSelection, teenvaLoopOwnsTurn } from '../src/chat-selection.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { planModeBlockReason } from '../src/plan-guard.ts';
import { OUTPUT_LIMIT_NUDGE, SYSTEM_PROMPT } from '../src/prompt.ts';
import { mergeMcpTools } from '../src/mcp-tools.ts';
import { defaultBackoff, retryAfterMs, runAgent } from '../src/runtime.ts';
import { TOOL_DEFINITIONS } from '../src/tool-definitions.ts';
import { ModelError, type AgentModel, type ModelProfile, type ModelRequest, type ModelResponse, type RunOptions } from '../src/types.ts';

const root = '/repo';
const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

function host(): MemoryHost {
	return new MemoryHost(root);
}

function run(options: Partial<RunOptions> & { model: AgentModel; host: MemoryHost }): Promise<ReturnType<typeof runAgent>> {
	return runAgent({
		profile,
		mode: 'agent',
		backoff: async () => {},
		...options,
	});
}

describe('plan mode command guard', () => {
	it('blocks rm, bash -c rm, redirects, and chained mutations', () => {
		assert.match(planModeBlockReason('rm -rf x') ?? '', /rm/);
		assert.match(planModeBlockReason('bash -c "rm -rf x"') ?? '', /rm/);
		assert.match(planModeBlockReason('cat file > out') ?? '', /redirection/);
		assert.match(planModeBlockReason('npm test && rm x') ?? '', /rm|npm/);
		assert.equal(planModeBlockReason('ls'), undefined);
		assert.equal(planModeBlockReason('git status'), undefined);
		assert.match(planModeBlockReason('git push') ?? '', /git push/);
	});

	it('does not run a plan-mode rm or bash -c rm', async () => {
		const workspace = host();
		workspace.files.set('/repo/a.ts', 'keep');
		const result = await run({
			host: workspace,
			mode: 'plan',
			userMessage: 'clean the tree',
			model: script([
				{ toolCalls: [{ id: '1', name: 'run_terminal', input: { command: 'rm -rf x' } }] },
				{ toolCalls: [{ id: '2', name: 'run_terminal', input: { command: 'bash -c "rm -rf x"' } }] },
				{ toolCalls: [{ id: '3', name: 'present_plan', input: { plan: 'Do not delete anything.' } }] },
			]),
		});
		assert.deepEqual(workspace.commands, []);
		assert.equal(workspace.files.get('/repo/a.ts'), 'keep');
		assert.equal(result.stopReason, 'plan');
		assert.match(result.messages.map(message => message.content).join('\n'), /Unknown tool run_terminal/);
	});
});

describe('agent loop', () => {
	it('stops on the 5th identical search call without a 5th search', async () => {
		const workspace = host();
		let searches = 0;
		const original = workspace.search.bind(workspace);
		workspace.search = async input => {
			searches++;
			return original(input);
		};
		const result = await run({
			host: workspace,
			userMessage: 'find it',
			model: {
				async complete(): Promise<ModelResponse> {
					return { toolCalls: [{ id: 'r', name: 'search', input: { query: 'session' } }] };
				},
			},
		});
		assert.equal(result.stopReason, 'loop_detected');
		assert.equal(searches, 4);
	});

	it('stops after 3 output-limit nudges', async () => {
		let calls = 0;
		const result = await run({
			host: host(),
			userMessage: 'write a novel',
			model: {
				async complete(): Promise<ModelResponse> {
					calls++;
					return { hitOutputLimit: true, text: 'partial' };
				},
			},
		});
		assert.equal(result.stopReason, 'output_limit');
		assert.equal(calls, 4);
		const nudges = result.messages.filter(message => message.content === OUTPUT_LIMIT_NUDGE);
		assert.equal(nudges.length, 3);
	});

	it('retries a 500 twice and then finishes the turn', async () => {
		let calls = 0;
		const result = await run({
			host: host(),
			mode: 'ask',
			userMessage: 'hello',
			model: {
				async complete(): Promise<ModelResponse> {
					calls++;
					if (calls <= 2) {
						throw new ModelError('unavailable', 'retryable', 500);
					}
					return { text: 'recovered' };
				},
			},
		});
		assert.equal(calls, 3);
		assert.equal(result.stopReason, 'model_stop');
		assert.equal(result.finalText, 'recovered');
	});

	it('honours Retry-After and caps exponential backoff (P0-C.9.F2)', async () => {
		assert.equal(retryAfterMs('2'), 2000);
		assert.equal(retryAfterMs('20'), 15_000);
		assert.equal(retryAfterMs(undefined), undefined);
		const started = Date.now();
		await defaultBackoff(1, '0');
		assert.ok(Date.now() - started < 500);
	});

	it('compacts on overflow and keeps the latest user message', async () => {
		const seen: ModelRequest[] = [];
		let calls = 0;
		const workspace = host();
		const result = await run({
			host: workspace,
			mode: 'ask',
			initialMessages: [
				{ role: 'user', content: 'OLD_TOPIC' },
				{ role: 'assistant', content: 'ack' },
			],
			userMessage: 'LATEST_REQUEST',
			model: {
				async complete(request): Promise<ModelResponse> {
					seen.push(request);
					calls++;
					if (calls === 1) {
						throw new ModelError('context length exceeded', 'overflow');
					}
					if (request.purpose === 'summarize') {
						return { text: 'Request: OLD_TOPIC\nFiles: (none)' };
					}
					return { text: 'ok' };
				},
			},
		});
		assert.equal(result.stopReason, 'model_stop');
		const summaryCall = seen.find(request => request.purpose === 'summarize');
		assert.match(JSON.stringify(summaryCall?.messages), /OLD_TOPIC/);
		const retry = seen.find(request => request.purpose !== 'summarize' && request !== seen[0]);
		const retryText = JSON.stringify(retry?.messages);
		assert.match(retryText, /LATEST_REQUEST/);
		assert.match(retryText, /Session summary\. Not a new request/);
		assert.match(retryText, /OLD_TOPIC/);
		assert.match([...workspace.files.keys()].join('\n'), /session-\d+\.jsonl/);
		assert.equal([...workspace.files.keys()].some(file => file.includes(`${path.sep}.teenva${path.sep}sessions${path.sep}`)), false);
	});

	it('summarizes a tool result from the current turn instead of leaving it in the tail', async () => {
		const seen: ModelRequest[] = [];
		const result = await run({
			host: host(),
			mode: 'ask',
			initialMessages: [
				{ role: 'user', content: 'LATEST_REQUEST' },
				{
					role: 'assistant',
					content: '',
					toolCalls: [{ id: 't', name: 'read_files', input: { files: [{ path: 'a.ts' }] } }],
				},
				{ role: 'tool', name: 'read_files', toolCallId: 't', content: `HUGE_TOOL_BODY ${'x'.repeat(300_000)}` },
			],
			model: {
				async complete(request): Promise<ModelResponse> {
					seen.push(request);
					if (request.purpose === 'summarize') {
						return { text: 'Request: LATEST_REQUEST\nFiles: a.ts — read' };
					}
					return { text: 'ok' };
				},
			},
		});
		assert.equal(result.stopReason, 'model_stop');
		const agent = seen.find(request => request.purpose !== 'summarize');
		const body = JSON.stringify(agent?.messages);
		assert.match(body, /LATEST_REQUEST/);
		assert.match(body, /Session summary\. Not a new request/);
		assert.match(body, /a\.ts/);
		assert.doesNotMatch(body, /HUGE_TOOL_BODY/);
		assert.match(JSON.stringify(seen.find(request => request.purpose === 'summarize')?.messages), /HUGE_TOOL_BODY/);
	});

	it('stops when a second overflow still cannot shrink the prompt', async () => {
		let overflows = 0;
		const result = await run({
			host: host(),
			mode: 'ask',
			initialMessages: [
				{ role: 'user', content: 'OLD_TOPIC' },
				{ role: 'assistant', content: 'ack' },
			],
			userMessage: 'LATEST_REQUEST',
			model: {
				async complete(request): Promise<ModelResponse> {
					if (request.purpose === 'summarize') {
						return { text: 'Request: OLD_TOPIC' };
					}
					overflows++;
					throw new ModelError('the context size is too large', 'overflow');
				},
			},
		});
		assert.equal(overflows, 3);
		assert.equal(result.stopReason, 'error');
		assert.match(result.stopDetail ?? '', /re-read from the history file/);
	});

	it('folds the tail when the user sends /compact done', async () => {
		let focus = '';
		const result = await run({
			host: host(),
			mode: 'ask',
			initialMessages: [
				{ role: 'user', content: 'OLD_TOPIC' },
				{ role: 'assistant', content: 'ack' },
			],
			userMessage: '/compact done auth bug',
			model: {
				async complete(request): Promise<ModelResponse> {
					if (request.purpose === 'summarize') {
						focus = request.system;
						return { text: 'Request: OLD_TOPIC\nNext step: auth bug' };
					}
					return { text: 'continued' };
				},
			},
		});
		assert.match(focus, /auth bug/);
		assert.equal(result.stopReason, 'model_stop');
		const body = JSON.stringify(result.messages);
		assert.match(body, /Session summary\. Not a new request/);
		assert.match(body, /\/compact done auth bug/);
		assert.match(body, /OLD_TOPIC/);
	});

	it('refuses a non-unique edit and leaves the file unchanged', async () => {
		const workspace = host();
		workspace.files.set('/repo/a.ts', 'one\ntwo\none\n');
		const result = await run({
			host: workspace,
			userMessage: 'replace one',
			model: script([
				{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts', replacements: [{ old: 'one', new: '1' }] } }] },
				{ text: 'stopped' },
				{ text: 'stopped' },
			]),
		});
		assert.equal(workspace.files.get('/repo/a.ts'), 'one\ntwo\none\n');
		assert.match(result.messages.map(message => message.content).join('\n'), /Unknown tool edit/);
		assert.notEqual(result.stopReason, 'finish');
	});

	it('does not finish when a named file was never written', async () => {
		const result = await run({
			host: host(),
			userMessage: 'ship it',
			model: script([
				{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done', files: ['missing.ts'] } }] },
				{ text: 'cannot' },
				{ text: 'cannot' },
			]),
		});
		assert.notEqual(result.stopReason, 'finish');
		assert.match(result.messages.map(message => message.content).join('\n'), /was not written/);
	});

	it('does not finish a debug run that still contains TEENVA_DEBUG', async () => {
		const workspace = host();
		workspace.files.set('/repo/a.ts', 'start();');
		const result = await run({
			host: workspace,
			mode: 'debug',
			userMessage: 'fix it',
			harnessTools: true,
			model: script([
				{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'a.ts' }] } }] },
				{ toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts', old: 'start();', new: 'console.log("TEENVA_DEBUG");' } }] },
				{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'fixed', files: ['a.ts'] } }] },
				{ text: 'still logging' },
				{ text: 'still logging' },
			]),
		});
		assert.notEqual(result.stopReason, 'finish');
		assert.match(result.messages.map(message => message.content).join('\n'), /TEENVA_DEBUG/);
	});

	it('restores a checkpoint without erasing the transcript', async () => {
		const workspace = host();
		workspace.files.set('/repo/a.ts', 'before');
		const result = await run({
			host: workspace,
			userMessage: 'change the file',
			model: script([
				{ toolCalls: [{ id: 'e', name: 'remember', input: { fact: 'the port is 8080' } }] },
				{ text: 'remembered' },
			]),
		});
		assert.equal(result.stopReason, 'model_stop');
		assert.match(workspace.files.get('/repo/.teenva/memories.md') ?? '', /8080/);
		assert.ok(result.checkpointId);
		await workspace.restore(result.checkpointId);
		assert.equal(workspace.files.get('/repo/.teenva/memories.md'), undefined);
		assert.equal(workspace.files.get('/repo/a.ts'), 'before');
		assert.match(result.messages.map(message => message.content).join('\n'), /change the file/);
	});
});

describe('cursor-shaped phase 1 behavior', () => {
	it('blocks finish while diagnostics are dirty unless ignored', async () => {
		const workspace = host();
		workspace.files.set('/repo/a.ts', 'export const n = 1\n');
		workspace.diagnostics = [{ path: 'a.ts', message: 'unused' }];
		const blocked = await run({
			host: workspace,
			userMessage: 'done?',
			model: script([
				{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done', files: ['a.ts'] } }] },
				{ text: 'lint' },
				{ text: 'lint' },
			]),
		});
		assert.notEqual(blocked.stopReason, 'finish');
		assert.match(blocked.messages.map(message => message.content).join('\n'), /finish blocked/);

		const allowed = await run({
			host: workspace,
			ignoreLints: true,
			userMessage: 'done?',
			model: script([
				{ toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'done', files: ['a.ts'] } }] },
			]),
		});
		assert.equal(allowed.stopReason, 'finish');
	});

	it('does not return image bytes when vision is disabled', async () => {
		const workspace = host();
		workspace.files.set('/repo/shot.png', 'SECRET_BYTES');
		let reads = 0;
		const original = workspace.readFile.bind(workspace);
		workspace.readFile = async filePath => {
			if (filePath.endsWith('shot.png')) {
				reads++;
			}
			return original(filePath);
		};
		const result = await run({
			host: workspace,
			mode: 'ask',
			userMessage: 'what is in the screenshot',
			model: script([
				{ toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'shot.png' }] } }] },
				{ text: 'no image' },
			]),
		});
		assert.equal(reads, 0);
		const transcript = result.messages.map(message => message.content).join('\n');
		assert.match(transcript, /Unknown tool read_files/);
		assert.doesNotMatch(transcript, /SECRET_BYTES/);
	});

	it('loads a user-invoked skill only after /name', async () => {
		const skills = [
			{ name: 'migrations', description: 'How schema changes ship', body: 'Use the migration runner.' },
			{ name: 'goal', description: 'Long running objective', body: 'SECRET_SKILL', userInvokedOnly: true },
		];
		const seen: string[] = [];
		const blocked = await run({
			host: host(),
			mode: 'ask',
			skills,
			userMessage: 'load goal',
			model: {
				async complete(request): Promise<ModelResponse> {
					seen.push(request.system);
					return { toolCalls: [{ id: 's', name: 'load_skill', input: { name: 'goal' } }] };
				},
			},
		});
		assert.doesNotMatch(seen[0], /SECRET_SKILL/);
		assert.match(blocked.messages.map(message => message.content).join('\n'), /only when the user invokes \/goal/);

		const allowed = await run({
			host: host(),
			mode: 'ask',
			skills,
			invokedSkills: ['goal'],
			userMessage: '/goal ship the migration',
			model: script([
				{ toolCalls: [{ id: 's', name: 'load_skill', input: { name: 'goal' } }] },
				{ text: 'loaded' },
			]),
		});
		assert.match(allowed.messages.map(message => message.content).join('\n'), /SECRET_SKILL/);
	});

	it('runs an explore subagent without the parent transcript or edit tool', async () => {
		const seen: ModelRequest[] = [];
		const result = await run({
			host: host(),
			exploreModelId: 'teenva-ai-small',
			subagentModels: ['teenva-ai', 'teenva-ai-small'],
			userMessage: 'PARENT_SECRET where is the session created',
			model: {
				async complete(request): Promise<ModelResponse> {
					seen.push(request);
					if (request.profile === 'parent') {
						const parentTurns = seen.filter(item => item.profile === 'parent').length;
						if (parentTurns === 1) {
							return {
								toolCalls: [{ id: 't', name: 'task', input: { profile: 'explore', prompt: 'find the session function' } }],
							};
						}
						return { text: 'found it' };
					}
					assert.equal(request.modelId, 'teenva-ai-small');
					assert.deepEqual(request.tools.map(tool => tool.name), ['search', 'read_cached_output', 'git_status', 'diff_stat', 'failing_checks']);
					assert.doesNotMatch(JSON.stringify(request.messages), /PARENT_SECRET/);
					return { text: 'session.ts' };
				},
			},
		});
		assert.match(result.messages.map(message => message.content).join('\n'), /session\.ts/);
	});

	it('returns a review table and rejects an unknown subagent model', async () => {
		const profiles: string[] = [];
		const reviewed = await run({
			host: host(),
			userMessage: 'PARENT_SECRET review this',
			model: {
				async complete(request): Promise<ModelResponse> {
					profiles.push(request.profile);
					if (request.profile === 'parent') {
						if (profiles.filter(profileName => profileName === 'parent').length === 1) {
							return {
								toolCalls: [{ id: 't', name: 'task', input: { profile: 'review', prompt: 'review the diff' } }],
							};
						}
						return { text: 'thanks' };
					}
					assert.equal(request.profile, 'review');
					assert.doesNotMatch(JSON.stringify(request.messages), /PARENT_SECRET/);
					return {
						toolCalls: [{
							id: 'sr',
							name: 'submit_review',
							input: { findings: [{ severity: 'high', location: 'a.ts:3', finding: 'null deref' }] },
						}],
					};
				},
			},
		});
		assert.match(reviewed.messages.map(message => message.content).join('\n'), /\| high \| a\.ts:3 \| null deref \|/);

		const rejected = await run({
			host: host(),
			subagentModels: ['teenva-ai'],
			userMessage: 'review',
			model: script([
				{ toolCalls: [{ id: 't', name: 'task', input: { profile: 'explore', prompt: 'look', modelId: 'nope' } }] },
				{ text: 'ok' },
				{ text: 'ok' },
			]),
		});
		assert.match(rejected.messages.map(message => message.content).join('\n'), /Unknown modelId nope/);
		assert.match(rejected.messages.map(message => message.content).join('\n'), /teenva-ai/);
	});

	it('asks before delete and reports the tool call', async () => {
		const workspace = host();
		workspace.files.set('/repo/old.ts', 'gone');
		const events: string[] = [];
		const denied = await run({
			host: workspace,
			userMessage: 'delete it',
			approve: async () => false,
			onTool: event => events.push(`${event.phase}:${event.name}`),
			model: script([
				{ toolCalls: [{ id: 'd', name: 'delete_file', input: { path: 'old.ts' } }] },
				{ text: 'stopped' },
			]),
		});
		assert.equal(workspace.files.get('/repo/old.ts'), 'gone');
		assert.match(denied.messages.map(message => message.content).join('\n'), /Unknown tool delete_file/);
		assert.deepEqual(events, ['start:delete_file', 'end:delete_file']);
		assert.equal(workspace.files.has('/repo/old.ts'), true);
	});

	it('attaches a glob rule only when the tool touches a matching path', async () => {
		const workspace = host();
		workspace.files.set('/repo/src/db/a.ts', 'alpha');
		workspace.files.set('/repo/src/other.ts', 'keep');
		const result = await run({
			host: workspace,
			userMessage: 'edit both',
			globRules: [{ source: '.teenva/rules/db.md', globs: ['src/db/**/*.ts'], body: 'Use migrations.' }],
			model: script([
				{
					toolCalls: [
						{ id: 'db', name: 'search', input: { query: 'alpha', path: 'src/db/a.ts' } },
						{ id: 'other', name: 'search', input: { query: 'keep', path: 'src/other.ts' } },
					],
				},
				{ text: 'done' },
			]),
		});
		const db = result.messages.find(message => message.toolCallId === 'db');
		const other = result.messages.find(message => message.toolCallId === 'other');
		assert.match(db?.content ?? '', /Use migrations/);
		assert.doesNotMatch(other?.content ?? '', /Use migrations/);
	});

	it('stores a long tool result and reads the rest by id', async () => {
		const workspace = host();
		workspace.files.set('/repo/big.ts', `${'x'.repeat(80)}\n`.repeat(200));
		let step = 0;
		const result = await run({
			host: workspace,
			userMessage: 'read the big file',
			model: {
				async complete(request): Promise<ModelResponse> {
					step++;
					if (step === 1) {
						return { toolCalls: [{ id: 'read1', name: 'search', input: { query: 'x', path: 'big.ts' } }] };
					}
					if (step === 2) {
						const preview = request.messages.find(message => message.toolCallId === 'read1')?.content ?? '';
						const id = /cached as ([^;]+);/.exec(preview)?.[1];
						assert.equal(id, 'read1');
						assert.ok((preview ?? '').length < 20_000);
						return { toolCalls: [{ id: 'rest', name: 'read_cached_output', input: { id } }] };
					}
					return { text: 'done' };
				},
			},
		});
		const rest = result.messages.find(message => message.toolCallId === 'rest');
		assert.match(rest?.content ?? '', /x{20,}/);
		assert.doesNotMatch(rest?.content ?? '', /No cached output/);
	});

	it('runs /shell literally and does not call the model', async () => {
		const workspace = host();
		let calls = 0;
		const result = await run({
			host: workspace,
			userMessage: '/shell npm test',
			model: {
				async complete(): Promise<ModelResponse> {
					calls++;
					return { text: 'should not run' };
				},
			},
		});
		assert.equal(calls, 0);
		assert.deepEqual(workspace.commands, ['npm test']);
		assert.equal(result.stopReason, 'finish');
	});
});

describe('MCP tools', () => {
	it('offers an editor MCP tool and runs it through the host', async () => {
		const workspace = host();
		const calls: Array<{ name: string; input: unknown }> = [];
		let offered = false;
		workspace.listMcpTools = async () => [{
			name: 'mcp_figma_get_design',
			description: 'Read a Figma node\nMCP server: Figma',
			inputSchema: { type: 'object', properties: { nodeId: { type: 'string' } } },
		}];
		workspace.callMcpTool = async (name, input) => {
			calls.push({ name, input });
			return { output: 'frame: Button' };
		};
		const result = await run({
			host: workspace,
			userMessage: 'look at the design',
			model: {
				async complete(request): Promise<ModelResponse> {
					offered = offered || request.tools.some(tool => tool.name === 'mcp_figma_get_design');
					if (calls.length === 0) {
						return { toolCalls: [{ id: 'm1', name: 'mcp_figma_get_design', input: { nodeId: '1:2' } }] };
					}
					return { toolCalls: [{ id: 'f', name: 'finish', input: { summary: 'saw the button' } }] };
				},
			},
		});
		assert.equal(offered, true);
		assert.deepEqual(calls, [{ name: 'mcp_figma_get_design', input: { nodeId: '1:2' } }]);
		assert.match(result.messages.map(message => message.content).join('\n'), /frame: Button/);
		assert.equal(result.stopReason, 'finish');
	});

	it('keeps a built-in tool when an MCP server reuses its name', () => {
		const merged = mergeMcpTools(
			[{ name: 'read_files', description: 'read', inputSchema: {} }],
			[{ name: 'read_files', description: 'not this', inputSchema: {} }, { name: 'bad name', description: 'no', inputSchema: {} }, { name: 'mcp_ok', description: 'yes', inputSchema: {} }],
		);
		assert.deepEqual(merged.tools.map(tool => tool.name), ['read_files', 'mcp_ok']);
		assert.deepEqual([...merged.mcpNames], ['mcp_ok']);
	});
});

describe('Teenva model selection', () => {
	it('recognizes the built-in model id and maps chat modes', () => {
		assert.equal(isTeenvaModelSelection({ id: 'teenva-ai', vendor: 'customendpoint', name: 'Teenva AI' }), true);
		assert.equal(isTeenvaModelSelection({ id: 'customendpoint/Teenva AI/teenva-ai', vendor: 'customendpoint' }), true);
		assert.equal(isTeenvaModelSelection({ id: 'gpt-4.1', vendor: 'copilot', name: 'Teenva AI' }), false);
		assert.equal(isTeenvaModelSelection({ id: 'customendpoint/Other/llama', vendor: 'customendpoint', name: 'Llama' }), false);
		assert.equal(agentModeFromChatMode('Ask'), 'ask');
		assert.equal(agentModeFromChatMode('Plan'), 'plan');
		assert.equal(agentModeFromChatMode('Debug'), 'debug');
		assert.equal(agentModeFromChatMode('Edit'), 'agent');
		assert.equal(agentModeFromChatMode(undefined), 'agent');
		assert.equal(teenvaLoopOwnsTurn({ id: 'other-model', vendor: 'customendpoint', name: 'Other' }, false), false);
		assert.equal(teenvaLoopOwnsTurn({ id: 'teenva-ai', vendor: 'customendpoint' }, false), true);
		assert.equal(teenvaLoopOwnsTurn({ id: 'other-model', vendor: 'customendpoint', name: 'Other' }, true), false);
		assert.equal(teenvaLoopOwnsTurn({ id: 'teenva-ai', vendor: 'customendpoint' }, true), false);
		assert.deepEqual(codingAgentMetadata(false), { client: 'teenva-coder' });
		assert.deepEqual(codingAgentMetadata(true), { client: 'teenva-coder', task: 'context_compaction' });
		assert.deepEqual(codingAgentMetadata(false, { modeName: 'Plan', sessionId: 's1', reasoning: 'off', promptAddendum: 'v1' }), {
			client: 'teenva-coder', phase: 'plan', mode: 'plan', session_id: 's1', reasoning: 'off', prompt_addendum: 'v1',
		});
		assert.equal(codingAgentMetadata(false, { repoId: 'abc123' }).repo_id, 'abc123');
		assert.deepEqual(codingAgentMetadata(true, { modeName: 'Agent', reasoning: 'auto' }), { client: 'teenva-coder', task: 'context_compaction', phase: 'summary' });
		assert.equal(codingAgentMetadata(false, { modeName: 'Ask' }).phase, 'plan');
		assert.equal(codingAgentMetadata(false, { modeName: 'Debug' }).phase, 'debug');
		assert.equal(codingAgentMetadata(false, { modeName: undefined }).phase, 'agent');
	});
});

describe('prompt and tool snapshots', () => {
	it('matches the committed system prompt and tool definitions', () => {
		const fixtureDir = path.join(import.meta.dirname, 'fixtures');
		const prompt = readFileSync(path.join(fixtureDir, 'system-prompt.txt'), 'utf8');
		const tools = readFileSync(path.join(fixtureDir, 'tools.json'), 'utf8');
		assert.equal(prompt, SYSTEM_PROMPT);
		assert.equal(tools, `${JSON.stringify(TOOL_DEFINITIONS, null, 2)}\n`);
	});
});

function script(responses: ModelResponse[]): AgentModel {
	let index = 0;
	return {
		async complete(): Promise<ModelResponse> {
			const response = responses[Math.min(index, responses.length - 1)];
			index++;
			return response;
		},
	};
}
