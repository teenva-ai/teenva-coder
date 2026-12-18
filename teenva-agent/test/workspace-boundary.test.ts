import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	commandBoundaryReason,
	toolBoundaryReason,
	workspaceBoundaryNote,
} from '../src/workspace-boundary.ts';

const ROOT = '/home/dev/app';
const ROOTS = [ROOT];
const HOME = '/home/dev';
const options = { home: HOME };

describe('workspace boundary: prompt note', () => {
	it('names every folder and says writes outside are blocked', () => {
		const note = workspaceBoundaryNote([ROOT, '/home/dev/lib']);
		assert.match(note, /\/home\/dev\/app/);
		assert.match(note, /\/home\/dev\/lib/);
		assert.match(note, /blocked/);
		assert.match(note, /Never guess a home-directory path/);
	});

	it('is empty without a workspace', () => {
		assert.equal(workspaceBoundaryNote([]), '');
	});
});

describe('workspace boundary: file tools', () => {
	it('blocks create_directory outside the workspace', () => {
		const reason = toolBoundaryReason(ROOTS, 'create_directory', { dirPath: '/home/dev/other/newdir' }, options);
		assert.match(reason ?? '', /outside the workspace/);
	});

	it('allows create_directory inside, including nested and the root itself', () => {
		assert.equal(toolBoundaryReason(ROOTS, 'create_directory', { dirPath: '/home/dev/app/src/new' }, options), undefined);
		assert.equal(toolBoundaryReason(ROOTS, 'create_directory', { dirPath: ROOT }, options), undefined);
	});

	it('blocks a sibling folder that only shares a name prefix', () => {
		const reason = toolBoundaryReason(ROOTS, 'create_file', { filePath: '/home/dev/app-old/a.ts', content: '' }, options);
		assert.match(reason ?? '', /outside the workspace/);
	});

	it('blocks dot-dot escapes and ~ paths, allows a folder named ..foo', () => {
		assert.match(toolBoundaryReason(ROOTS, 'create_file', { filePath: '/home/dev/app/../x.ts' }, options) ?? '', /outside/);
		assert.match(toolBoundaryReason(ROOTS, 'create_file', { filePath: '~/notes.txt' }, options) ?? '', /outside/);
		assert.equal(toolBoundaryReason(ROOTS, 'create_file', { filePath: '/home/dev/app/..foo/a.ts' }, options), undefined);
	});

	it('resolves relative paths against the first workspace folder', () => {
		assert.equal(toolBoundaryReason(ROOTS, 'create_file', { filePath: 'src/a.ts' }, options), undefined);
		assert.match(toolBoundaryReason(ROOTS, 'create_file', { filePath: '../escape.ts' }, options) ?? '', /outside/);
	});

	it('supports multi-root workspaces', () => {
		const roots = [ROOT, '/home/dev/lib'];
		assert.equal(toolBoundaryReason(roots, 'create_file', { filePath: '/home/dev/lib/a.ts' }, options), undefined);
		assert.match(toolBoundaryReason(roots, 'create_file', { filePath: '/home/dev/third/a.ts' }, options) ?? '', /outside/);
	});

	it('accepts the contributed copilot_ tool names and JSON string input', () => {
		assert.match(toolBoundaryReason(ROOTS, 'copilot_createDirectory', { dirPath: '/etc/x' }, options) ?? '', /outside/);
		assert.match(toolBoundaryReason(ROOTS, 'create_file', JSON.stringify({ filePath: '/etc/x' }), options) ?? '', /outside/);
	});

	it('checks every file in multi_replace_string_in_file', () => {
		const reason = toolBoundaryReason(ROOTS, 'multi_replace_string_in_file', {
			replacements: [
				{ filePath: '/home/dev/app/a.ts', oldString: 'a', newString: 'b' },
				{ filePath: '/home/dev/elsewhere/b.ts', oldString: 'a', newString: 'b' },
			],
		}, options);
		assert.match(reason ?? '', /elsewhere/);
	});

	it('checks apply_patch Add, Update, Delete, and Move headers', () => {
		const inside = '*** Begin Patch\n*** Update File: /home/dev/app/a.ts\n@@\n-a\n+b\n*** End Patch';
		assert.equal(toolBoundaryReason(ROOTS, 'apply_patch', { input: inside }, options), undefined);
		for (const header of ['Add File: /tmp/x.ts', 'Delete File: /home/dev/x.ts', 'Move to: /var/y.ts']) {
			const patch = `*** Begin Patch\n*** ${header}\n*** End Patch`;
			assert.match(toolBoundaryReason(ROOTS, 'apply_patch', { input: patch }, options) ?? '', /outside/, header);
		}
	});

	it('ignores untitled and virtual URIs, accepts file URIs', () => {
		assert.equal(toolBoundaryReason(ROOTS, 'edit_notebook_file', { filePath: 'untitled:Untitled-1' }, options), undefined);
		assert.equal(toolBoundaryReason(ROOTS, 'create_file', { filePath: 'file:///home/dev/app/a.ts' }, options), undefined);
		assert.match(toolBoundaryReason(ROOTS, 'create_file', { filePath: 'file:///etc/a' }, options) ?? '', /outside/);
	});

	it('does not judge read tools or unknown tools', () => {
		assert.equal(toolBoundaryReason(ROOTS, 'read_file', { filePath: '/etc/hosts' }, options), undefined);
		assert.equal(toolBoundaryReason(ROOTS, 'list_dir', { path: '/usr' }, options), undefined);
	});

	it('does nothing without a workspace folder', () => {
		assert.equal(toolBoundaryReason([], 'create_file', { filePath: '/etc/x' }, options), undefined);
	});

	it('allows the extra prefixes it is given', () => {
		const allowed = { home: HOME, allowedOutside: ['/tmp/scratch'] };
		assert.equal(toolBoundaryReason(ROOTS, 'create_file', { filePath: '/tmp/scratch/a.txt' }, allowed), undefined);
		assert.match(toolBoundaryReason(ROOTS, 'create_file', { filePath: '/tmp/other/a.txt' }, allowed) ?? '', /outside/);
	});
});

describe('workspace boundary: terminal commands', () => {
	const run = (command: string) => commandBoundaryReason(ROOTS, command, options);

	it('blocks mkdir with an outside absolute path or ~', () => {
		assert.match(run('mkdir -p /home/dev/other/new') ?? '', /outside/);
		assert.match(run('mkdir ~/new') ?? '', /outside/);
		assert.match(run('mkdir $HOME/new') ?? '', /outside/);
	});

	it('allows mkdir and friends inside the workspace', () => {
		assert.equal(run('mkdir -p src/new'), undefined);
		assert.equal(run('mkdir -p /home/dev/app/src/new'), undefined);
		assert.equal(run('touch a.ts b.ts && rm -rf dist'), undefined);
	});

	it('blocks relative paths that climb out', () => {
		assert.match(run('mkdir ../sibling') ?? '', /outside/);
		assert.match(run('rm -rf ../../x') ?? '', /outside/);
	});

	it('blocks cd out of the workspace, because the terminal keeps the directory', () => {
		assert.match(run('cd /tmp') ?? '', /leaves the workspace/);
		assert.match(run('cd ..') ?? '', /leaves the workspace/);
		assert.match(run('cd') ?? '', /leaves the workspace/);
		assert.match(run('cd ~') ?? '', /leaves the workspace/);
		assert.match(run('cd -') ?? '', /cannot track/);
	});

	it('allows cd inside and tracks it for later commands in the same line', () => {
		assert.equal(run('cd src && mkdir new'), undefined);
		assert.match(run('cd src && mkdir ../../escape') ?? '', /outside/);
		assert.equal(run('cd src/../lib && ls'), undefined);
	});

	it('checks every segment of a chained command', () => {
		assert.match(run('npm test; mkdir /opt/x') ?? '', /outside/);
		assert.match(run('ls\nmkdir /opt/x') ?? '', /outside/);
		assert.match(run('true || mkdir /opt/x') ?? '', /outside/);
		assert.match(run('sleep 1 & mkdir /opt/x') ?? '', /outside/);
	});

	it('checks redirect targets, but not stream duplication or /dev', () => {
		assert.match(run('echo hi > /etc/motd') ?? '', /outside/);
		assert.match(run('echo hi >> ~/log.txt') ?? '', /outside/);
		assert.match(run('echo hi 2>/tmp/err') ?? '', /outside/);
		assert.equal(run('echo hi > out.txt'), undefined);
		assert.equal(run('npm test 2>&1'), undefined);
		assert.equal(run('npm test > /dev/null 2>&1'), undefined);
	});

	it('checks only the destination of cp, rsync, and install', () => {
		assert.equal(run('cp /usr/share/doc/a.txt ./a.txt'), undefined);
		assert.match(run('cp a.txt /var/www/a.txt') ?? '', /outside/);
		assert.match(run('cp -t /srv a.txt') ?? '', /outside/);
	});

	it('checks mv sources and targets', () => {
		assert.match(run('mv a.txt /srv/a.txt') ?? '', /outside/);
		assert.match(run('mv /srv/a.txt a.txt') ?? '', /outside/);
	});

	it('checks download and archive destinations', () => {
		assert.match(run('curl -o /tmp/x.zip https://example.com/x.zip') ?? '', /outside/);
		assert.match(run('wget -P ~/Downloads https://example.com/x') ?? '', /outside/);
		assert.match(run('unzip x.zip -d /opt/x') ?? '', /outside/);
		assert.match(run('tar -xf a.tar -C /opt/x') ?? '', /outside/);
		assert.equal(run('curl -o dist/x.zip https://example.com/x.zip'), undefined);
	});

	it('checks git clone, init, and worktree add destinations', () => {
		assert.match(run('git clone https://example.com/r.git /opt/r') ?? '', /outside/);
		assert.match(run('git clone --depth 1 https://example.com/r.git ../r') ?? '', /outside/);
		assert.match(run('git init /opt/new') ?? '', /outside/);
		assert.match(run('git worktree add ../wt main') ?? '', /outside/);
		assert.equal(run('git clone https://example.com/r.git vendor/r'), undefined);
		assert.equal(run('git -C /elsewhere status'), undefined);
	});

	it('looks inside sh -c and bash -c scripts', () => {
		assert.match(run('bash -c "mkdir /opt/x"') ?? '', /outside/);
		assert.equal(run('bash -c "mkdir src/x"'), undefined);
	});

	it('skips env assignments and sudo before the program', () => {
		assert.match(run('FOO=1 mkdir /opt/x') ?? '', /outside/);
		assert.match(run('sudo mkdir /opt/x') ?? '', /outside/);
	});

	it('does not judge reads, resolves known variables, and judges unresolvable ones as write targets', () => {
		assert.equal(run('cat /etc/hosts'), undefined);
		assert.equal(run('ls /usr/lib'), undefined);
		assert.equal(run('cat $BUILD_DIR/x'), undefined);
		assert.equal(run('rm -rf $(pwd)/dist'), undefined);
		assert.equal(run('echo "a > b"'), undefined);
		// 6.4.F3: an unknown variable used as a write target is no longer waved through.
		assert.match(run('mkdir $BUILD_DIR/x') ?? '', /cannot resolve.*literal path inside the workspace/s);
	});

	it('does nothing without a workspace folder', () => {
		assert.equal(commandBoundaryReason([], 'mkdir /opt/x', options), undefined);
	});
});

describe('workspace boundary: terminal tool', () => {
	it('reads command from the tool input and honours a cwd outside the workspace', () => {
		assert.match(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'mkdir /opt/x', explanation: 'x', isBackground: false }, options) ?? '', /outside/);
		assert.equal(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'mkdir src/x' }, options), undefined);
		assert.match(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'mkdir x', cwd: '/opt' }, options) ?? '', /outside the workspace \(x -> \/opt\/x\)/);
		assert.equal(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'ls', cwd: '/opt' }, options), undefined);
		assert.equal(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'cd /home/dev/app && mkdir x', cwd: '/opt' }, options), undefined);
		assert.match(toolBoundaryReason(ROOTS, 'run_in_terminal', { command: 'cd .. && mkdir x', cwd: '/opt' }, options) ?? '', /leaves the workspace/);
		assert.match(toolBoundaryReason(ROOTS, 'run_in_terminal', JSON.stringify({ command: 'mkdir /opt/x' }), options) ?? '', /outside/);
	});
});
