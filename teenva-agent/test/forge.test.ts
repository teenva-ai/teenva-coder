import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORGE_CAP } from '../src/forge.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import type { AgentModel, ModelProfile } from '../src/types.ts';

const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

function model(complete: AgentModel['complete']): AgentModel {
	return { complete };
}

describe('github forge tools', () => {
	it('reads status and a capped diff stat without a shell', async () => {
		const workspace = new MemoryHost('/repo-forge');
		workspace.argvResults.push({ exitCode: 0, output: '## main\n M src/a.ts\n' });
		workspace.argvResults.push({ exitCode: 0, output: `${'src/a.ts | 1 +\n'.repeat(2_000)}` });
		workspace.argvResults.push({ exitCode: 0, output: 'src/a.ts | 1 +\n' });
		const result = await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			userMessage: 'what changed',
			model: model(async request => {
				const names = request.tools.map(tool => tool.name);
				assert.ok(names.includes('git_status'));
				assert.ok(names.includes('diff_stat'));
				assert.equal(names.includes('create_pull_request'), false);
				if (request.messages.some(message => message.toolCallId === 'd')) {
					return { text: 'seen' };
				}
				if (request.messages.some(message => message.toolCallId === 's')) {
					return { toolCalls: [{ id: 'd', name: 'diff_stat', input: { path: 'src/a.ts' } }] };
				}
				return { toolCalls: [{ id: 's', name: 'git_status', input: {} }] };
			}),
		});
		assert.deepEqual(workspace.argv[0], { file: 'git', args: ['status', '--short', '--branch'] });
		assert.deepEqual(workspace.argv[1], { file: 'git', args: ['diff', '--stat', '--', 'src/a.ts'] });
		assert.deepEqual(workspace.argv[2], { file: 'git', args: ['diff', '--stat', '--cached', '--', 'src/a.ts'] });
		assert.equal(workspace.commands.length, 0);
		const body = result.messages.map(message => message.content).join('\n');
		assert.match(body, /Forge: github/);
		assert.match(body, /## main/);
		assert.match(body, /forge output truncated/);
		const diff = result.messages.find(message => message.toolCallId === 'd');
		assert.ok(diff);
		assert.ok((diff?.content.length ?? 0) < FORGE_CAP + 80);

		const outside = new MemoryHost('/repo-forge-out');
		await runAgent({
			profile,
			host: outside,
			mode: 'plan',
			backoff: async () => {},
			userMessage: 'diff',
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'stopped' };
				}
				return { toolCalls: [{ id: 'd', name: 'diff_stat', input: { path: '../secret' } }] };
			}),
		});
		assert.equal(outside.argv.length, 0);
	});

	it('asks before opening a pull request and passes the title as one argument', async () => {
		const workspace = new MemoryHost('/repo-forge-pr');
		const denied = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			approve: async () => false,
			userMessage: 'open a pr',
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'denied' };
				}
				return { toolCalls: [{ id: 'p', name: 'create_pull_request', input: { title: 'Ship $(rm)', body: 'Notes' } }] };
			}),
		});
		assert.match(denied.messages.map(message => message.content).join('\n'), /not approved/);
		assert.equal(workspace.argv.length, 0);

		let asked = '';
		const badBase = await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			approve: async action => {
				asked = action;
				return true;
			},
			userMessage: 'open a pr',
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'opened' };
				}
				return { toolCalls: [{ id: 'p', name: 'create_pull_request', input: { title: 'Ship $(rm)', body: 'Notes', base: '--force' } }] };
			}),
		});
		assert.match(badBase.messages.map(message => message.content).join('\n'), /base must be a branch name/);
		assert.equal(asked, '');
		assert.equal(workspace.argv.length, 0);

		workspace.argvResults.push({ exitCode: 0, output: 'https://github.com/example/repo/pull/4\n' });

		await runAgent({
			profile,
			host: workspace,
			mode: 'agent',
			backoff: async () => {},
			approve: async action => {
				asked = action;
				return true;
			},
			userMessage: 'open a pr',
			model: model(async request => {
				if (request.messages.some(message => message.toolCallId)) {
					return { text: 'opened' };
				}
				return { toolCalls: [{ id: 'p', name: 'create_pull_request', input: { title: 'Ship $(rm)', body: 'Notes', base: 'main' } }] };
			}),
		});
		assert.match(asked, /create pull request Ship \$\(rm\)/);
		assert.equal(workspace.argv[0]?.file, 'gh');
		assert.deepEqual(workspace.argv[0]?.args, ['pr', 'create', '--title', 'Ship $(rm)', '--body', 'Notes', '--base', 'main']);
	});

	it('lists only failing checks and hides the pull request tool in plan mode', async () => {
		const workspace = new MemoryHost('/repo-forge-checks');
		workspace.argvResults.push({
			exitCode: 1,
			output: 'lint\tpass\t1s\thttps://example.test/lint\nbuild\tfail\t3s\thttps://example.test/build\n',
		});
		const result = await runAgent({
			profile,
			host: workspace,
			mode: 'plan',
			backoff: async () => {},
			userMessage: 'checks',
			model: model(async request => {
				assert.equal(request.tools.some(tool => tool.name === 'create_pull_request'), false);
				if (request.messages.some(message => message.toolCallId === 'c')) {
					return { text: 'listed' };
				}
				if (request.messages.some(message => message.toolCallId === 'p')) {
					return { toolCalls: [{ id: 'c', name: 'failing_checks', input: {} }] };
				}
				return { toolCalls: [{ id: 'p', name: 'create_pull_request', input: { title: 'Nope', body: 'No' } }] };
			}),
		});
		const body = result.messages.map(message => message.content).join('\n');
		assert.match(body, /not available in plan mode/);
		assert.match(body, /build\tfail/);
		assert.doesNotMatch(body, /lint\tpass/);
		assert.deepEqual(workspace.argv[0], { file: 'gh', args: ['pr', 'checks'] });
	});
});
