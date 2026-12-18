import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';
import { chooseTerminalShell } from '../src/terminal-shell.ts';

const onWindows = (found: string[]) => ({
	platform: 'win32' as const,
	pathEnv: 'C:\\Windows\\System32;C:\\Program Files\\PowerShell\\7',
	exists: (file: string) => found.includes(file),
});

describe('terminal shell', () => {
	it('uses sh -c on macOS and Linux', () => {
		for (const platform of ['darwin', 'linux'] as const) {
			assert.deepEqual(chooseTerminalShell({ platform }), { file: 'sh', args: ['-c'], kind: 'sh' });
		}
	});

	it('prefers pwsh, then Windows PowerShell, then cmd on Windows', () => {
		assert.equal(chooseTerminalShell(onWindows(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\powershell.exe'])).kind, 'pwsh');
		assert.equal(chooseTerminalShell(onWindows(['C:\\Windows\\System32\\powershell.exe'])).kind, 'powershell');
		const cmd = chooseTerminalShell(onWindows([]));
		assert.equal(cmd.kind, 'cmd');
		assert.deepEqual(cmd.args, ['/d', '/s', '/c']);
		assert.equal(cmd.verbatim, true);
	});

	it('PowerShell runs without a profile or prompts', () => {
		const shell = chooseTerminalShell(onWindows(['C:\\Windows\\System32\\powershell.exe']));
		assert.deepEqual(shell.args, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
	});

	it('the disk host reports the shell that runs the commands', () => {
		const host = new DiskHost('/tmp');
		assert.equal(host.platform?.shell, chooseTerminalShell().kind);
	});
});
