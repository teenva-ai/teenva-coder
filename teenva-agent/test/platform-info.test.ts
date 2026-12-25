import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createChatCompletionsModel } from '../src/chat-completions.ts';
import { codingAgentMetadata } from '../src/chat-selection.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { detectPlatform, findOnPath, platformMetadata, platformNote, shellKind, type PlatformInputs } from '../src/platform-info.ts';
import { buildSystemPrompt } from '../src/prompt.ts';
import { runAgent } from '../src/runtime.ts';
import type { AgentModel, ModelRequest, ModelResponse } from '../src/types.ts';

function files(map: Record<string, string>, binaries: string[] = []): Pick<PlatformInputs, 'readText' | 'exists'> {
	return {
		readText: path => map[path],
		exists: path => binaries.includes(path),
	};
}

const ubuntu = (extra?: PlatformInputs): PlatformInputs => ({
	platform: 'linux',
	arch: 'x64',
	release: '6.8.0-45-generic',
	env: { SHELL: '/bin/bash', PATH: '/usr/local/bin:/usr/bin', HOME: '/home/alice', USER: 'alice', HOSTNAME: 'alice-laptop' },
	...files({ '/etc/os-release': 'PRETTY_NAME="Ubuntu 24.04 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n', '/proc/version': 'Linux version 6.8.0-45-generic (buildd@lcy02) (gcc)' }, ['/usr/bin/apt']),
	...extra,
});

describe('detectPlatform', () => {
	it('detects Ubuntu 24.04', () => {
		const info = detectPlatform(ubuntu());
		assert.deepEqual(platformMetadata(info), { platform: 'linux', distro: 'ubuntu', os_version: '24.04', arch: 'x64', shell: 'bash', pkg: 'apt' });
		assert.equal(platformNote(info).split('\n')[0], 'Terminal platform: Ubuntu 24.04 (Linux x64), shell bash, package manager apt');
	});

	it('detects debian, fedora, arch and alpine', () => {
		const cases: Array<[string, string, string, string]> = [
			['ID=debian\nVERSION_ID="12"\n', 'debian', '12', 'apt'],
			['ID=fedora\nVERSION_ID=40\n', 'fedora', '40', 'dnf'],
			['NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n', 'arch', '', 'pacman'],
			['ID=alpine\nVERSION_ID=3.20.3\n', 'alpine', '3.20.3', 'apk'],
		];
		for (const [text, distro, version, pkg] of cases) {
			const manager = { apt: '/usr/bin/apt', dnf: '/usr/bin/dnf', pacman: '/usr/bin/pacman', apk: '/sbin/apk' }[pkg]!;
			const info = detectPlatform({ ...ubuntu(), ...files({ '/etc/os-release': text }, [manager]), env: { PATH: '/usr/bin:/sbin', SHELL: '/bin/sh' } });
			const meta = platformMetadata(info);
			assert.equal(meta.distro, distro);
			assert.equal(meta.os_version, version || undefined);
			assert.equal(meta.pkg, pkg);
			assert.equal(meta.shell, 'sh');
		}
	});

	it('falls back to the distro package manager when PATH has none, and to none for an unknown distro', () => {
		assert.equal(detectPlatform({ ...ubuntu(), ...files({ '/etc/os-release': 'ID=ubuntu\n' }) }).pkg, 'apt');
		const missing = detectPlatform({ ...ubuntu(), ...files({}) });
		assert.equal(missing.distro, 'unknown');
		assert.equal(missing.pkg, 'none');
		assert.equal(platformMetadata(missing).distro, 'unknown');
		assert.match(platformNote(missing), /^Terminal platform: Linux \(x64\), shell bash\n/);
		assert.match(platformNote(missing), /No package manager was found/);
	});

	it('detects macOS arm64 with zsh and brew', () => {
		const info = detectPlatform({
			platform: 'darwin', arch: 'arm64', release: '24.1.0',
			env: { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
			...files({ '/System/Library/CoreServices/SystemVersion.plist': '<dict><key>ProductVersion</key>\n<string>15.1.1</string></dict>' }, ['/opt/homebrew/bin/brew']),
		});
		assert.deepEqual(platformMetadata(info), { platform: 'macos', os_version: '15.1', arch: 'arm64', shell: 'zsh', pkg: 'brew' });
		assert.equal(platformNote(info).split('\n')[0], 'Terminal platform: macOS 15.1 (arm64), shell zsh, package manager brew');
		const noPlist = detectPlatform({ platform: 'darwin', arch: 'x64', release: '23.4.0', env: {}, ...files({}) });
		assert.equal(noPlist.osVersion, '14');
		assert.equal(noPlist.pkg, 'none');
	});

	it('detects Windows 11 with PowerShell and with cmd', () => {
		const base: PlatformInputs = {
			platform: 'win32', arch: 'x64', release: '10.0.22631',
			...files({}, ['C:\\Users\\bob\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe']),
		};
		const path = 'C:\\Windows\\System32;C:\\Users\\bob\\AppData\\Local\\Microsoft\\WindowsApps';
		const ps = detectPlatform({ ...base, env: { PATH: path, PSModulePath: 'C:\\x', ComSpec: 'C:\\Windows\\System32\\cmd.exe' } });
		assert.deepEqual(platformMetadata(ps), { platform: 'windows', os_version: '11', arch: 'x64', shell: 'powershell', pkg: 'winget' });
		assert.match(platformNote(ps), /^Terminal platform: Windows 11 \(x64\), shell PowerShell, package manager winget/);
		assert.match(platformNote(ps), /not &&/);
		const cmd = detectPlatform({ ...base, env: { PATH: path, PSModulePath: 'C:\\x', PROMPT: '$P$G' } });
		assert.equal(cmd.shell, 'cmd');
		assert.match(platformNote(cmd), /%NAME%/);
		const explicit = detectPlatform({ ...base, env: { PATH: path }, shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' });
		assert.equal(explicit.shell, 'pwsh');
		assert.equal(detectPlatform({ ...base, release: '10.0.19045', env: {}, ...files({}) }).osVersion, '10');
	});

	it('detects WSL Ubuntu from /proc/version and from the env', () => {
		const proc = detectPlatform(ubuntu(files({ '/etc/os-release': 'ID=ubuntu\nVERSION_ID="22.04"\n', '/proc/version': 'Linux version 5.15.153.1-microsoft-standard-WSL2' }, ['/usr/bin/apt'])));
		assert.equal(proc.wsl, true);
		assert.equal(platformMetadata(proc).wsl, '1');
		const env = detectPlatform({ ...ubuntu(), env: { SHELL: '/bin/bash', PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu' } });
		assert.equal(env.wsl, true);
		const note = platformNote(proc);
		assert.match(note, /^Terminal platform: Ubuntu 22\.04 \(Linux x64, WSL\)/);
		assert.match(note, /\/mnt\/c/);
		assert.equal(platformMetadata(detectPlatform(ubuntu())).wsl, undefined);
	});

	it('keeps output regex-safe and free of personal data', () => {
		const hostile = detectPlatform({
			platform: 'linux', arch: 'X64 weird!!', release: '1',
			env: { SHELL: '/home/alice/bin/zsh', USER: 'alice', HOSTNAME: 'alice-laptop', PATH: '/home/alice/bin' },
			...files({ '/etc/os-release': 'ID="Evil Distro; rm -rf /"\nVERSION_ID="1 2 3 /home/alice"\n', '/proc/version': 'Linux version 6.8 (alice@alice-laptop)' }),
		});
		const meta = platformMetadata(hostile);
		for (const [key, value] of Object.entries(meta)) {
			assert.match(value, /^[a-z0-9._-]{1,32}$/, key);
		}
		const blob = JSON.stringify(meta) + platformNote(hostile) + JSON.stringify(platformMetadata(detectPlatform(ubuntu())));
		for (const secret of ['alice', 'laptop', '/home', 'buildd', '6.8.0']) {
			assert.equal(blob.includes(secret), false, secret);
		}
		assert.equal(meta.distro, 'unknown');
		assert.equal(meta.arch, undefined);
		const other = detectPlatform({ platform: 'freebsd', arch: 'x64', env: {}, ...files({}) });
		assert.equal(platformMetadata(other).platform, undefined);
		assert.ok(platformNote(other).startsWith('Terminal platform: freebsd'));
	});

	it('caches the default detection per process', () => {
		assert.equal(detectPlatform(), detectPlatform());
	});
});

describe('shellKind and findOnPath', () => {
	it('normalizes shell paths', () => {
		assert.equal(shellKind('/bin/zsh'), 'zsh');
		assert.equal(shellKind('/usr/bin/fish'), 'fish');
		assert.equal(shellKind('/usr/bin/dash'), 'sh');
		assert.equal(shellKind('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), 'powershell');
		assert.equal(shellKind('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'pwsh');
		assert.equal(shellKind('cmd.exe'), 'cmd');
		assert.equal(shellKind('Command Prompt'), 'cmd');
		assert.equal(shellKind('Git Bash'), 'bash');
		assert.equal(shellKind('/usr/bin/nu'), undefined);
		assert.equal(shellKind(''), undefined);
		assert.equal(shellKind(undefined), undefined);
	});

	it('finds binaries with an injected exists', () => {
		const exists = (path: string) => path === '/b/brew';
		assert.equal(findOnPath(['brew'], { pathEnv: '/a:/b', delimiter: ':', separator: '/', exists }), 'brew');
		assert.equal(findOnPath(['apt'], { pathEnv: '/a:/b', delimiter: ':', separator: '/', exists }), undefined);
		assert.equal(findOnPath(['brew'], { pathEnv: '', delimiter: ':', separator: '/', exists, extraDirs: ['/b'] }), 'brew');
		assert.equal(findOnPath(['winget'], { pathEnv: 'C:\\w\\', delimiter: ';', separator: '\\', exists: p => p === 'C:\\w\\winget.exe', extensions: ['.exe'] }), 'winget');
	});
});

describe('platform note', () => {
	it('is at most 6 lines and has one sentinel line for every platform', () => {
		for (const info of [detectPlatform(ubuntu()), detectPlatform(ubuntu({ env: { WSL_DISTRO_NAME: 'x' } })), detectPlatform({ platform: 'darwin', arch: 'arm64', release: '24.0.0', env: {}, ...files({}) })]) {
			const note = platformNote(info);
			assert.ok(note.split('\n').length <= 6);
			assert.equal(note.match(/Terminal platform:/g)?.length, 1);
			assert.ok(note.startsWith('Terminal platform:'));
		}
	});

});

describe('metadata', () => {
	it('includes platform keys only when platform info is passed', () => {
		const info = detectPlatform(ubuntu());
		assert.deepEqual(codingAgentMetadata(false), { client: 'teenva-coder' });
		assert.deepEqual(codingAgentMetadata(false, { modeName: 'Agent' }), { client: 'teenva-coder', phase: 'agent', mode: 'agent' });
		assert.deepEqual(codingAgentMetadata(false, { modeName: 'Agent', platform: info }), {
			client: 'teenva-coder', phase: 'agent', mode: 'agent', platform: 'linux', distro: 'ubuntu', os_version: '24.04', arch: 'x64', shell: 'bash', pkg: 'apt',
		});
	});
});

describe('system prompt and request wiring', () => {
	const base = { maxOutputTokens: 32_000, rules: [], skillCatalog: '' };

	it('contains the note exactly once, and not for review profiles', () => {
		const note = platformNote(detectPlatform(ubuntu()));
		const prompt = buildSystemPrompt({ ...base, platformNote: note });
		assert.equal(prompt.match(/Terminal platform:/g)?.length, 1);
		assert.equal(buildSystemPrompt(base).includes('Terminal platform:'), false);
		assert.equal(buildSystemPrompt({ ...base, platformNote: note, profile: 'review' }).includes('Terminal platform:'), false);
	});

	function recorder(requests: ModelRequest[]): AgentModel {
		return {
			async complete(request: ModelRequest): Promise<ModelResponse> {
				requests.push(request);
				return { text: 'done', toolCalls: [] };
			},
		};
	}

	const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 32_000 };

	it('puts the note in every mode, from options or host', async () => {
		const info = detectPlatform({ platform: 'darwin', arch: 'arm64', release: '24.0.0', env: { SHELL: '/bin/zsh' }, ...files({}, ['/opt/homebrew/bin/brew']) });
		for (const mode of ['ask', 'plan', 'agent', 'debug'] as const) {
			const requests: ModelRequest[] = [];
			await runAgent({ model: recorder(requests), host: new MemoryHost('/ws'), profile, mode, userMessage: 'hi', platform: info, maxTurns: 1 });
			assert.equal(requests[0].system.match(/Terminal platform:/g)?.length, 1, mode);
			assert.match(requests[0].system, /Terminal platform: macOS 15 \(arm64\), shell zsh, package manager brew/);
			assert.equal(requests[0].platform, info);
		}
		const fromHost = new MemoryHost('/ws');
		fromHost.platform = info;
		const hostRequests: ModelRequest[] = [];
		await runAgent({ model: recorder(hostRequests), host: fromHost, profile, mode: 'agent', userMessage: 'hi', maxTurns: 1 });
		assert.match(hostRequests[0].system, /Terminal platform: macOS/);

	});

	it('sends the platform keys in the chat completions metadata', async () => {
		const info = detectPlatform(ubuntu());
		const bodies: Array<{ metadata: Record<string, string> }> = [];
		const model = createChatCompletionsModel({
			url: 'https://example.invalid/chat/completions', modelId: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000, platform: info,
			fetchImpl: async (_input, init) => {
				bodies.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
			},
		});
		const request: ModelRequest = { system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], modelId: 'teenva-ai', profile: 'parent' };
		await model.complete(request);
		assert.deepEqual(bodies[0].metadata, { client: 'teenva-coder', platform: 'linux', distro: 'ubuntu', os_version: '24.04', arch: 'x64', shell: 'bash', pkg: 'apt' });
	});
});
