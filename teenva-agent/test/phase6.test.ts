import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { prepareCloudRun } from '../src/cloud.ts';
import { runCli, type CliIo } from '../src/cli.ts';
import { DiskHost } from '../src/disk-host.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { parseAllowlist, scheduleBlockReason } from '../src/schedule.ts';
import type { AgentModel } from '../src/types.ts';

function io(env: Record<string, string | undefined> = {}): CliIo & { out: string; err: string } {
	const captured = { out: '', err: '', env, stdout: (text: string) => { captured.out += text; }, stderr: (text: string) => { captured.err += text; } };
	return captured;
}

function textModel(text: string, onCall?: () => void): AgentModel {
	return {
		async complete() {
			onCall?.();
			return { text };
		},
	};
}

describe('phase 6 distribution', () => {
	it('runs a prompt through the CLI without printing the API key', async () => {
		const captured = io({ TEENVA_API_KEY: 'secret-key-value' });
		const code = await runCli(['run', '--message', 'say pong'], captured, {
			host: new MemoryHost('/repo-cli'),
			model: textModel('pong'),
		});
		assert.equal(code, 0);
		assert.match(captured.out, /pong/);
		assert.doesNotMatch(captured.out, /secret-key-value/);
	});

	it('runs a command only after a yes, or always with --yes, and shows the steps', async () => {
		const attempt = async (flags: string[], answer?: string) => {
			const host = new MemoryHost('/repo-cli-yes');
			const captured = { ...io(), asked: [] as string[] };
			const ask = answer === undefined ? undefined : async (question: string) => { captured.asked.push(question); return answer; };
			await runCli(['run', '--message', 'make the folder', ...flags], { ...captured, ask, stdout: () => { }, stderr: text => { captured.err += text; } }, {
				host,
				model: { complete: async request => request.messages.some(message => message.toolCallId) ? { text: '', toolCalls: [{ id: 'c2', name: 'finish', input: { summary: 'done' } }] } : { text: '', toolCalls: [{ id: 'c1', name: 'run_terminal', input: { command: 'mkdir out' } }] } },
			});
			return { ran: host.commands.includes('mkdir out'), asked: captured.asked.join(), err: captured.err };
		};
		assert.equal((await attempt([])).ran, false);
		assert.equal((await attempt([], 'n')).ran, false);
		const yes = await attempt([], 'y');
		assert.equal(yes.ran, true);
		assert.match(yes.asked, /Allow: run mkdir out/);
		const always = await attempt(['--yes']);
		assert.equal(always.ran, true);
		assert.match(always.err, /\+ run_terminal \{"command":"mkdir out"\}/);
		assert.match(always.err, /\[finish, 2 steps, \d+ s\]/);
		assert.equal((await attempt(['--yes', '--quiet'])).err, '');
	});

	it('chat keeps the conversation between messages until /exit', async () => {
		const lines = ['my name is Ana', '', 'what is my name?', '/exit', 'never sent'];
		const seen: string[] = [];
		const code = await runCli(['chat', '--quiet'], { ...io(), ask: async () => lines.shift() }, {
			host: new MemoryHost('/repo-cli-chat'),
			model: { complete: async request => { seen.push(request.messages.filter(message => message.role === 'user').map(message => message.content).join(' | ')); return { text: '', toolCalls: [{ id: `f${seen.length}`, name: 'finish', input: { summary: 'ok' } }] }; } },
		});
		assert.equal(code, 0);
		assert.equal(seen.length, 2);
		assert.match(seen[1]!, /my name is Ana[^]*what is my name\?/);
		assert.deepEqual(lines, ['never sent']);
	});

	it('keeps plan mode from running a shell command', async () => {
		const workspace = new MemoryHost('/repo-cli-plan');
		const captured = io();
		const code = await runCli(['run', '--message', 'delete it', '--mode', 'plan'], captured, {
			host: workspace,
			model: {
				async complete(request) {
					const tool = request.messages.find(message => message.toolCallId);
					if (tool) {
						assert.match(tool.content, /blocked in plan mode/);
						return { text: 'blocked' };
					}
					return { toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'rm -rf /' } }] };
				},
			},
		});
		assert.equal(code, 0);
		assert.equal(workspace.commands.length, 0);
		assert.match(captured.out, /blocked/);
	});

	it('refuses a schedule whose MCP server is off the allowlist and runs one that is listed', async () => {
		assert.match(scheduleBlockReason(['github'], parseAllowlist('')) ?? '', /github/);
		assert.equal(scheduleBlockReason(['github'], parseAllowlist('github,linear')), undefined);
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-schedule-'));
		try {
			const host = new DiskHost(root);
			await host.writeFile(path.join(root, '.teenva', 'schedule.json'), `${JSON.stringify({
				name: 'nightly',
				prompt: 'check the build',
				mcpServers: ['github'],
			})}\n`);
			let calls = 0;
			const refused = io();
			const refusedCode = await runCli(['schedule', '--root', root, '--file', '.teenva/schedule.json', '--allow', ''], refused, {
				host,
				model: textModel('ran', () => { calls += 1; }),
			});
			assert.equal(refusedCode, 1);
			assert.equal(calls, 0);
			assert.match(refused.err, /not on the environment allowlist/);

			const allowed = io();
			const allowedCode = await runCli(['schedule', '--root', root, '--file', '.teenva/schedule.json', '--allow', 'github'], allowed, {
				host,
				model: textModel('ran', () => { calls += 1; }),
			});
			assert.equal(allowedCode, 0);
			assert.ok(calls > 0);
			assert.match(allowed.out, /Schedule nightly allowed/);
			assert.match(allowed.out, /ran/);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('requires a review link and drops secret env keys for a cloud run', async () => {
		const prepared = prepareCloudRun({
			reviewUrl: 'https://example.test/review/1',
			env: { TEENVA_API_KEY: 'secret-key-value', TEENVA_MODEL: 'teenva-ai', PATH: '/usr/bin' },
		});
		assert.equal(prepared.ok, true);
		if (prepared.ok) {
			assert.equal(prepared.run.env.TEENVA_API_KEY, undefined);
			assert.equal(prepared.run.env.TEENVA_MODEL, 'teenva-ai');
			assert.doesNotMatch(JSON.stringify(prepared.run.env), /secret-key-value/);
		}
		assert.equal(prepareCloudRun({ env: { PATH: '/usr/bin' } }).ok, false);

		let calls = 0;
		const missing = io({ TEENVA_API_KEY: 'secret-key-value', TEENVA_MODEL: 'teenva-ai' });
		const missingCode = await runCli(['cloud', '--message', 'ship'], missing, {
			host: new MemoryHost('/repo-cloud'),
			model: textModel('shipped', () => { calls += 1; }),
		});
		assert.equal(missingCode, 1);
		assert.equal(calls, 0);
		assert.match(missing.err, /review link/);

		const captured = io({ TEENVA_API_KEY: 'secret-key-value', TEENVA_MODEL: 'teenva-ai', PATH: '/usr/bin' });
		const code = await runCli(['cloud', '--message', 'ship', '--review-url', 'https://example.test/review/1'], captured, {
			host: new MemoryHost('/repo-cloud-2'),
			model: textModel('shipped', () => { calls += 1; }),
		});
		assert.equal(code, 0);
		assert.ok(calls > 0);
		assert.match(captured.out, /Review: https:\/\/example\.test\/review\/1/);
		assert.match(captured.out, /TEENVA_MODEL/);
		assert.doesNotMatch(captured.out, /TEENVA_API_KEY/);
		assert.doesNotMatch(captured.out, /secret-key-value/);
	});

	it('reads and writes only inside the CLI workspace', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-disk-'));
		try {
			const host = new DiskHost(root);
			await host.writeFile(path.join(root, 'src', 'a.ts'), 'export const value = 1\n');
			assert.match(await host.readFile(path.join(root, 'src', 'a.ts')), /value = 1/);
			const listed = await host.listFiles();
			assert.equal(listed.some(file => file.path.endsWith(`${path.sep}src${path.sep}a.ts`)), true);
			await assert.rejects(() => host.writeFile(path.join(root, '..', 'escape.txt'), 'no'));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
