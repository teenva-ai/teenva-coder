import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { RunChanges, unifiedHunks } from '../src/run-changes.ts';
import { runAgent } from '../src/runtime.ts';
import type { ModelRequest, ModelResponse } from '../src/types.ts';

const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
const call = (id: string, name: string, input: Record<string, unknown>): ModelResponse => ({ toolCalls: [{ id, name, input }] });

/** A workspace without git, as in the harness. */
function repo(count: number): MemoryHost {
	const host = new MemoryHost('/repo');
	for (let i = 0; i < count; i++) {
		host.files.set(`/repo/f${i}.ts`, 'one\n');
	}
	host.files.set('/repo/user.ts', 'pill(role)\n');
	host.runCommand = async command => {
		host.commands.push(command);
		return command.startsWith('git') ? { exitCode: 128, output: 'fatal: not a git repository' } : { exitCode: 0, output: 'ok' };
	};
	return host;
}

function edits(count: number): ModelResponse[] {
	return Array.from({ length: count }, (_, i) => [
		call(`r${i}`, 'read_files', { files: [{ path: `f${i}.ts` }] }),
		call(`e${i}`, 'edit', { path: `f${i}.ts`, old: 'one', new: 'two' }),
	]).flat();
}

async function run(host: MemoryHost, script: ModelResponse[], reviewer: ModelResponse[]) {
	const reviews: ModelRequest[] = [];
	const result = await runAgent({
		profile, host, mode: 'agent', userMessage: 'Fix the bug', backoff: async () => {}, harnessTools: true, approve: async () => true, maxTurns: 40, guards: { requirements: false },
		model: {
			async complete(request): Promise<ModelResponse> {
				if (request.profile === 'review') {
					reviews.push({ ...request, messages: [...request.messages] });
					return reviewer[Math.min(reviews.length, reviewer.length) - 1];
				}
				return script.shift() ?? { text: 'done' };
			},
		},
	});
	return { result, reviews, tools: result.messages.filter(message => message.role === 'tool').map(message => message.content) };
}

const check = call('c', 'run_terminal', { command: 'npm test' });
const finish = call('f', 'finish', { summary: 'Edited the files.' });

describe('what a reviewer gets', () => {
	it('the changes of the run without git, and a tool that opens files', async () => {
		const { reviews } = await run(repo(4), [...edits(4), check, finish], [call('o', 'read_files', { files: [{ path: 'user.ts' }] }), call('s', 'submit_review', { findings: [] })]);
		const task = String(reviews[0].messages[0].content);
		assert.match(task, /Diff:\n--- a\/f0\.ts\n\+\+\+ b\/f0\.ts\n@@ -1,1 \+1,1 @@\n-one\n\+two/);
		assert.match(task, /b\/f3\.ts/);
		assert.deepEqual(reviews[0].tools.map(tool => tool.name).sort(), ['read_cached_output', 'read_files', 'search', 'submit_review']);
		assert.match(String(reviews[1].messages.at(-1)?.content), /1\|pill\(role\)/);
	});

	it('an empty findings list is a clean review and the finish goes through', async () => {
		const { result, reviews, tools } = await run(repo(4), [...edits(4), check, finish], [call('s', 'submit_review', { findings: [] })]);
		assert.equal(reviews.length, 1, 'the review ends with the first submit_review');
		assert.equal(tools.filter(text => /finish refused/.test(text)).length, 0);
		assert.equal(result.stopReason, 'finish');
	});

	it('a review the model asks for gets the changes too', async () => {
		const { reviews } = await run(repo(2), [...edits(2), call('t', 'task', { profile: 'review', prompt: 'Review my change' }), check, finish], [call('s', 'submit_review', { findings: [] })]);
		assert.match(String(reviews[0].messages[0].content), /^Review my change\n\nDiff:\n--- a\/f0\.ts/);
	});

	it('cannot edit or run commands', async () => {
		const host = repo(4);
		await run(host, [...edits(4), check, finish], [call('x', 'edit', { path: 'user.ts', old: 'pill', new: 'x' }), call('y', 'run_terminal', { command: 'rm -rf .' }), call('s', 'submit_review', { findings: [] })]);
		assert.equal(host.files.get('/repo/user.ts'), 'pill(role)\n');
		assert.ok(!host.commands.includes('rm -rf .'));
	});
});

describe('RunChanges', () => {
	it('shows new and deleted files, and keeps the text from before the first edit', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/a.ts', 'a\n');
		host.files.set('/repo/gone.ts', 'x\n');
		const changes = new RunChanges(host);
		await changes.remember(['a.ts', 'gone.ts', 'new.ts']);
		host.files.set('/repo/a.ts', 'b\n');
		await changes.remember(['/repo/a.ts']);
		host.files.set('/repo/a.ts', 'c\n');
		host.files.delete('/repo/gone.ts');
		host.files.set('/repo/new.ts', 'n\n');
		const diff = await changes.diff() ?? '';
		assert.match(diff, /-a\n\+c/);
		assert.match(diff, /--- a\/gone\.ts\n\+\+\+ \/dev\/null\n@@ -1,1 \+0,0 @@\n-x/);
		assert.match(diff, /--- \/dev\/null\n\+\+\+ b\/new\.ts\n@@ -0,0 \+1,1 @@\n\+n/);
		assert.equal(changes.covers(['a.ts', '/repo/new.ts']), true);
		assert.equal(changes.covers(['by-command.ts']), false);
	});

	it('splits distant changes into hunks with the right line numbers', () => {
		const before = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
		const after = [...before];
		after[1] = 'changed';
		after.splice(20, 0, 'added');
		assert.equal(unifiedHunks(before.join('\n'), after.join('\n')), [
			'@@ -1,5 +1,5 @@', ' l1', '-l2', '+changed', ' l3', ' l4', ' l5',
			'@@ -18,6 +18,7 @@', ' l18', ' l19', ' l20', '+added', ' l21', ' l22', ' l23',
		].join('\n'));
	});
});
