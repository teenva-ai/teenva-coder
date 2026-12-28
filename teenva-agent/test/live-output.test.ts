import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';
import { TerminalBook, type CommandOutputEvent } from '../src/terminal-sessions.ts';

const LIMIT_NOTE = '\n[The rest of the output is not shown live.]\n';

function script(code: string): string {
	return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(code)}`;
}

/** Collects the pieces of the commands and waits until one fits. */
function recorder() {
	const events: CommandOutputEvent[] = [];
	const waiting = new Set<() => void>();
	return {
		events,
		listen: (event: CommandOutputEvent) => {
			events.push(event);
			waiting.forEach(check => check());
		},
		until: (fits: (event: CommandOutputEvent) => boolean) => new Promise<CommandOutputEvent>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('the piece did not come')), 10_000);
			const check = () => {
				const found = events.find(fits);
				if (found) {
					clearTimeout(timer);
					waiting.delete(check);
					resolve(found);
				}
			};
			waiting.add(check);
			check();
		}),
		text: () => events.map(event => event.text ?? '').join(''),
		phases: () => events.map(event => event.phase).filter((phase, index, all) => phase !== 'data' || all[index - 1] !== 'data'),
	};
}

describe('live command output', { skip: process.platform === 'win32' }, () => {
	let folder = '';
	before(() => { folder = mkdtempSync(path.join(tmpdir(), 'teenva-live-')); });
	after(() => rmSync(folder, { recursive: true, force: true }));

	function hostWith(listen: (event: CommandOutputEvent) => void): DiskHost {
		const host = new DiskHost(folder);
		host.onCommandOutput = listen;
		return host;
	}

	it('sends start, data and one end in order while the command runs', async () => {
		const log = recorder();
		const running = hostWith(log.listen).runCommand('echo one; sleep 1; echo two >&2; exit 3', '', { toolCallId: 'call' });
		await log.until(event => event.phase === 'data');
		assert.equal(log.text(), 'one\n');
		const result = await running;
		assert.deepEqual(result, { exitCode: 3, output: 'one\ntwo\n' });
		assert.deepEqual(log.phases(), ['start', 'data', 'end']);
		assert.equal(log.text(), 'one\ntwo\n');
		assert.equal(log.events.at(-1)?.exitCode, 3);
		assert.equal(new Set(log.events.map(event => event.commandId)).size, 1);
		assert.ok(log.events.every(event => event.toolCallId === 'call' && event.command.startsWith('echo one') && event.background === undefined));
	});

	it('merges many small writes', async () => {
		const log = recorder();
		const code = 'let n = 0; const t = setInterval(() => { process.stdout.write(n + ","); if (++n === 60) clearInterval(t); }, 5);';
		const result = await hostWith(log.listen).runCommand(script(code), '', { toolCallId: 'call' });
		assert.equal(log.text(), result.output);
		const pieces = log.events.filter(event => event.phase === 'data').length;
		assert.ok(pieces >= 1 && pieces < 30, `${pieces} pieces`);
	});

	it('gives every command its own id, also across hosts', async () => {
		const log = recorder();
		await Promise.all([hostWith(log.listen), hostWith(log.listen)].map(host => host.runCommand('echo hi', '', { toolCallId: 'call' })));
		assert.equal(new Set(log.events.map(event => event.commandId)).size, 2);
		assert.equal(log.events.filter(event => event.phase === 'end').length, 2);
	});

	it('does not break a character that is split over two chunks', async () => {
		const log = recorder();
		const code = 'const b = Buffer.from("a\\u20acb"); process.stdout.write(b.subarray(0, 2)); setTimeout(() => process.stdout.write(b.subarray(2)), 250);';
		await hostWith(log.listen).runCommand(script(code), '', { toolCallId: 'call' });
		assert.equal(log.text(), 'a\u20acb');
	});

	it('changes nothing without a tool call or a listener', async () => {
		const log = recorder();
		const plain = await hostWith(log.listen).runCommand('echo hi; exit 2', '');
		assert.equal(log.events.length, 0);
		assert.deepEqual(plain, { exitCode: 2, output: 'hi\n' });
		assert.deepEqual(await new DiskHost(folder).runCommand('echo hi; exit 2', '', { toolCallId: 'call' }), plain);
	});

	it('goes on when the listener throws', async () => {
		let calls = 0;
		const host = hostWith(() => {
			calls++;
			throw new Error('broken listener');
		});
		assert.deepEqual(await host.runCommand('echo hi', '', { toolCallId: 'call' }), { exitCode: 0, output: 'hi\n' });
		assert.equal(calls, 3);
	});

	it('ends once at the timeout, with the note the agent gets', async () => {
		const log = recorder();
		const result = await hostWith(log.listen).runCommand('echo hi; sleep 30', '', { toolCallId: 'call', timeoutMs: 1_000 });
		assert.deepEqual(result, { exitCode: 124, output: 'hi\n\n[stopped after 1000 ms]' });
		assert.deepEqual(log.phases(), ['start', 'data', 'end']);
		assert.equal(log.text(), result.output);
		assert.equal(log.events.at(-1)?.exitCode, 124);
	});

	it('ends once without an exit code after Stop', async () => {
		const log = recorder();
		const host = hostWith(log.listen);
		const running = host.runCommand('echo hi; sleep 30', '', { toolCallId: 'call' });
		await log.until(event => event.phase === 'data');
		host.stopCommands();
		await running;
		assert.deepEqual(log.phases(), ['start', 'data', 'end']);
		assert.equal('exitCode' in log.events.at(-1)!, false);
	});

	it('a background command reports after its tool call until it is killed', async () => {
		const log = recorder();
		const host = hostWith(log.listen);
		const { sessionId } = await host.runCommand('sleep 0.3; echo ready; sleep 30', '', { toolCallId: 'call', background: true });
		assert.deepEqual(log.phases(), ['start']);
		await log.until(event => event.phase === 'data');
		host.stopCommands();
		assert.equal(await host.killTerminal(sessionId!), 'ready\n');
		const end = await log.until(event => event.phase === 'end');
		assert.equal('exitCode' in end, false);
		assert.deepEqual(log.phases(), ['start', 'data', 'end']);
		assert.ok(log.events.every(event => event.background === true));
	});

	it('a background command that ends by itself has an exit code', async () => {
		const log = recorder();
		await hostWith(log.listen).runCommand('exit 4', '', { toolCallId: 'call', background: true });
		assert.equal((await log.until(event => event.phase === 'end')).exitCode, 4);
	});

	it('ends once when the command cannot start', async () => {
		const log = recorder();
		const result = await new TerminalBook().run('echo hi', path.join(folder, 'missing'), { toolCallId: 'call' }, log.listen);
		assert.equal(result.exitCode, 1);
		assert.match(result.output, /ENOENT/);
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.deepEqual(log.phases(), ['start', 'data', 'end']);
		assert.equal(log.text(), result.output);
	});

	it('stops sending after the limit and says so once', async () => {
		const log = recorder();
		const code = 'for (let i = 0; i < 14; i++) process.stdout.write("x".repeat(50000));';
		const result = await hostWith(log.listen).runCommand(script(code), '', { toolCallId: 'call' });
		assert.equal(result.exitCode, 0);
		assert.equal(log.text(), 'x'.repeat(500_000) + LIMIT_NOTE);
		assert.equal(log.events.filter(event => event.phase === 'end').length, 1);
	});
});
