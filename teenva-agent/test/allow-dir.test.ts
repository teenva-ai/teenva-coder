import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../src/cli.ts';
import type { ModelRequest } from '../src/types.ts';

describe('--allow-dir', () => {
	let base = '';
	const at = (...parts: string[]) => path.join(base, ...parts);
	beforeEach(() => {
		base = mkdtempSync(path.join(os.tmpdir(), 'teenva-allow-'));
		mkdirSync(at('project'));
		mkdirSync(at('notes'));
		mkdirSync(at('notes2'));
		writeFileSync(at('project', 'a.md'), 'hello\n');
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	/** Runs these tool calls one after another and returns the answers and the first request. */
	async function run(calls: Array<{ name: string; input: Record<string, unknown> }>, flags: string[]) {
		let step = 0;
		const requests: ModelRequest[] = [];
		const code = await runCli(['run', '--message', 'copy it', '--root', at('project'), '--yes', '--quiet', ...flags], { stdout: () => { }, stderr: () => { }, env: {} }, {
			model: { complete: async request => { requests.push(request); const call = calls[step++] ?? { name: 'finish', input: { summary: 'done' } }; return { text: '', toolCalls: [{ id: `c${step}`, ...call }] }; } },
		});
		return { code, first: JSON.stringify(requests[0]), answers: requests.at(-1)?.messages.filter(message => message.toolCallId).map(message => message.content).join('\n') ?? '' };
	}
	const copy = () => [{ name: 'run_terminal', input: { command: `cp a.md ${at('notes', 'b.md')}` } }];
	const create = (folder: string) => [{ name: 'edit', input: { path: at(folder, 'c.md'), old: '', new: 'new\n' } }];

	it('refuses other folders without it and names the option', async () => {
		const result = await run([...copy(), ...create('notes')], []);
		assert.match(result.answers, /--allow-dir/);
		assert.equal(existsSync(at('notes', 'b.md')) || existsSync(at('notes', 'c.md')), false);
	});

	it('allows only the given folder, for commands and edits, and tells the model', async () => {
		const result = await run([...copy(), ...create('notes'), ...create('notes2')], ['--allow-dir', at('notes')]);
		assert.equal(readFileSync(at('notes', 'b.md'), 'utf8'), 'hello\n');
		assert.equal(readFileSync(at('notes', 'c.md'), 'utf8'), 'new\n');
		assert.equal(existsSync(at('notes2', 'c.md')), false);
		assert.ok(result.first.includes(`change files in: ${at('notes')}`));
	});

	it('takes more than one folder', async () => {
		await run([...create('notes'), ...create('notes2')], ['--allow-dir', at('notes'), '--allow-dir', at('notes2')]);
		assert.ok(existsSync(at('notes', 'c.md')) && existsSync(at('notes2', 'c.md')));
	});

	it('needs a value', async () => {
		assert.equal((await run([], ['--allow-dir'])).code, 2);
		assert.equal((await run([], ['--allow-dir', '--yes'])).code, 2);
	});
});
