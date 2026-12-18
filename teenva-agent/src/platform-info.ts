import * as fs from 'node:fs';
import * as os from 'node:os';

/**
 * Which platform the user's terminal is on, so the model gives matching commands
 * (brew vs apt vs winget, PowerShell vs bash, `ls` vs `dir`, path separators).
 *
 * Everything that touches the machine is injectable, so the detection is testable on any OS.
 * Nothing here records a user name, host name, path or the exact kernel string.
 */

export type PlatformName = 'macos' | 'windows' | 'linux' | 'other';
export type ShellKind = 'bash' | 'zsh' | 'fish' | 'sh' | 'powershell' | 'pwsh' | 'cmd';

export interface PlatformInfo {
	platform: PlatformName;
	/** The `process.platform` value when `platform` is `other` (for example `freebsd`). */
	rawPlatform?: string;
	/** Linux only. The /etc/os-release ID, or `unknown`. */
	distro?: string;
	/** Linux only. The /etc/os-release VERSION_ID. */
	distroVersion?: string;
	/** The OS release the user would name: `24.04`, `15`, `11`. */
	osVersion?: string;
	arch?: string;
	shell?: ShellKind;
	/** brew, apt, dnf, yum, pacman, apk, zypper, winget, choco, scoop, or `none`. */
	pkg?: string;
	wsl?: boolean;
}

export interface PlatformInputs {
	platform?: string;
	arch?: string;
	/** `os.release()`. A Darwin kernel on macOS, `10.0.22631` on Windows. */
	release?: string;
	env?: Record<string, string | undefined>;
	/** A shell path or name that wins over the environment (the editor knows the terminal's shell). */
	shell?: string;
	/** Reads a text file. Returns undefined when it is absent. */
	readText?: (path: string) => string | undefined;
	/** Whether a file exists. Used for package-manager detection. */
	exists?: (path: string) => boolean;
}

const SAFE = /^[a-z0-9._-]{1,32}$/;

const DISTRO_NAMES: Record<string, string> = {
	ubuntu: 'Ubuntu',
	debian: 'Debian',
	fedora: 'Fedora',
	arch: 'Arch Linux',
	alpine: 'Alpine Linux',
	rhel: 'RHEL',
	centos: 'CentOS',
	rocky: 'Rocky Linux',
	almalinux: 'AlmaLinux',
	opensuse: 'openSUSE',
	'opensuse-leap': 'openSUSE Leap',
	'opensuse-tumbleweed': 'openSUSE Tumbleweed',
	linuxmint: 'Linux Mint',
	pop: 'Pop!_OS',
	kali: 'Kali Linux',
	manjaro: 'Manjaro',
	amzn: 'Amazon Linux',
};

const DISTRO_PKG: Record<string, string> = {
	ubuntu: 'apt', debian: 'apt', linuxmint: 'apt', pop: 'apt', kali: 'apt',
	fedora: 'dnf', rhel: 'dnf', rocky: 'dnf', almalinux: 'dnf', centos: 'dnf', amzn: 'dnf',
	arch: 'pacman', manjaro: 'pacman',
	alpine: 'apk',
	opensuse: 'zypper', 'opensuse-leap': 'zypper', 'opensuse-tumbleweed': 'zypper',
};

/** Package managers by binary name, in the order they are preferred. */
const LINUX_PKG: Array<[string, string[]]> = [
	['apt', ['apt', 'apt-get']],
	['dnf', ['dnf']],
	['yum', ['yum']],
	['pacman', ['pacman']],
	['apk', ['apk']],
	['zypper', ['zypper']],
	['brew', ['brew']],
];
const WINDOWS_PKG: Array<[string, string[]]> = [['winget', ['winget']], ['choco', ['choco']], ['scoop', ['scoop']]];

export interface FindOnPathOptions {
	/** The PATH value. */
	pathEnv: string | undefined;
	/** `;` on Windows, `:` elsewhere. */
	delimiter: string;
	/** `\\` on Windows, `/` elsewhere. */
	separator: string;
	exists: (path: string) => boolean;
	/** Executable suffixes to try, with the dot. Windows only. */
	extensions?: string[];
	/** Searched after PATH, for a GUI-launched process with a short PATH. */
	extraDirs?: string[];
}

/** The first of `names` that is an existing file in a PATH directory. Pure apart from `exists`. */
export function findOnPath(names: string[], options: FindOnPathOptions): string | undefined {
	const dirs = [
		...(options.pathEnv ? options.pathEnv.split(options.delimiter) : []),
		...(options.extraDirs ?? []),
	].map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => dir.length > 0);
	const suffixes = ['', ...(options.extensions ?? [])];
	for (const name of names) {
		for (const dir of dirs) {
			const base = dir.endsWith(options.separator) ? dir : `${dir}${options.separator}`;
			for (const suffix of suffixes) {
				if (options.exists(`${base}${name}${suffix}`)) {
					return name;
				}
			}
		}
	}
	return undefined;
}

/** Normalizes a shell path, executable or terminal profile name. Unrecognized shells give undefined. */
export function shellKind(pathOrName: string | undefined): ShellKind | undefined {
	if (!pathOrName) {
		return undefined;
	}
	const text = pathOrName.trim().toLowerCase();
	if (!text) {
		return undefined;
	}
	const leaf = text.split(/[\\/]/).pop() ?? text;
	const name = leaf.replace(/\.(exe|cmd|bat)$/, '');
	if (name === 'bash' || name === 'git-bash' || name === 'zsh' || name === 'fish' || name === 'cmd') {
		return name === 'git-bash' ? 'bash' : name;
	}
	if (name === 'sh' || name === 'dash' || name === 'ash' || name === 'ksh' || name === 'busybox') {
		return 'sh';
	}
	if (name === 'pwsh' || name === 'pwsh-preview') {
		return 'pwsh';
	}
	if (name === 'powershell') {
		return 'powershell';
	}
	// Terminal profile names such as "PowerShell", "Windows PowerShell", "Command Prompt", "Git Bash".
	if (name.includes('powershell')) {
		return name.includes('windows') ? 'powershell' : 'pwsh';
	}
	if (name.includes('command prompt')) {
		return 'cmd';
	}
	if (name.includes('git bash')) {
		return 'bash';
	}
	return undefined;
}

function parseOsRelease(text: string | undefined): { id?: string; versionId?: string } {
	if (!text) {
		return {};
	}
	const values = new Map<string, string>();
	for (const line of text.split(/\r?\n/)) {
		const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
		if (match) {
			values.set(match[1], match[2].replace(/^["']|["']$/g, '').trim());
		}
	}
	const id = values.get('ID')?.toLowerCase();
	return {
		id: id && SAFE.test(id) ? id : undefined,
		versionId: safeToken(values.get('VERSION_ID')),
	};
}

function safeToken(value: string | undefined): string | undefined {
	const text = value?.trim().toLowerCase();
	return text && SAFE.test(text) ? text : undefined;
}

function macVersion(release: string | undefined, plist: string | undefined): string | undefined {
	const product = plist ? /<key>ProductVersion<\/key>\s*<string>(\d+(?:\.\d+){0,2})<\/string>/.exec(plist)?.[1] : undefined;
	if (product) {
		return product.split('.').slice(0, 2).join('.');
	}
	const major = Number.parseInt(release ?? '', 10);
	if (!Number.isFinite(major) || major < 20) {
		return undefined;
	}
	// Darwin 20 is macOS 11 up to Darwin 24 (macOS 15). Darwin 25 is macOS 26.
	return String(major >= 25 ? major + 1 : major - 9);
}

function windowsVersion(release: string | undefined): string | undefined {
	const match = /^(\d+)\.(\d+)\.(\d+)/.exec(release ?? '');
	if (!match || match[1] !== '10') {
		return undefined;
	}
	return Number(match[3]) >= 22_000 ? '11' : '10';
}

function defaultPlatformInputs(): Required<Pick<PlatformInputs, 'platform' | 'arch' | 'release' | 'env' | 'readText' | 'exists'>> {
	return {
		platform: process.platform,
		arch: process.arch,
		release: os.release(),
		env: process.env,
		readText: path => {
			try {
				return fs.readFileSync(path, 'utf8');
			} catch {
				return undefined;
			}
		},
		exists: path => {
			try {
				return fs.statSync(path).isFile();
			} catch {
				return false;
			}
		},
	};
}

/** Cached for the process. Pass `inputs` to detect without the cache (tests, a remote host). */
let cached: PlatformInfo | undefined;

export function detectPlatform(inputs?: PlatformInputs): PlatformInfo {
	if (!inputs && cached) {
		return cached;
	}
	const info = detect({ ...defaultPlatformInputs(), ...stripUndefined(inputs ?? {}) });
	if (!inputs) {
		cached = info;
	}
	return info;
}

export function resetPlatformCache(): void {
	cached = undefined;
}

function stripUndefined<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function detect(inputs: ReturnType<typeof defaultPlatformInputs> & PlatformInputs): PlatformInfo {
	const { env, readText, exists } = inputs;
	const arch = safeToken(inputs.arch);
	const raw = inputs.platform;
	if (raw === 'darwin') {
		const pkg = findOnPath(['brew'], {
			pathEnv: env.PATH, delimiter: ':', separator: '/', exists,
			extraDirs: ['/opt/homebrew/bin', '/usr/local/bin'],
		}) ? 'brew' : 'none';
		return {
			platform: 'macos',
			osVersion: macVersion(inputs.release, readText('/System/Library/CoreServices/SystemVersion.plist')),
			arch,
			shell: shellKind(inputs.shell ?? env.SHELL) ?? 'zsh',
			pkg,
		};
	}
	if (raw === 'win32') {
		const extensions = (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map(e => e.toLowerCase()).filter(e => e.startsWith('.'));
		const pkg = detectPackageManager(WINDOWS_PKG, { pathEnv: env.PATH ?? env.Path, delimiter: ';', separator: '\\', exists, extensions: [...extensions, '.ps1'] });
		return {
			platform: 'windows',
			osVersion: windowsVersion(inputs.release),
			arch,
			shell: shellKind(inputs.shell) ?? windowsShell(env),
			pkg,
		};
	}
	if (raw === 'linux') {
		const osRelease = parseOsRelease(readText('/etc/os-release') ?? readText('/usr/lib/os-release'));
		const distro = osRelease.id ?? 'unknown';
		const proc = readText('/proc/version');
		const wsl = Boolean(env.WSL_DISTRO_NAME) || (proc !== undefined && /microsoft|wsl/i.test(proc));
		const found = findInDirs(LINUX_PKG, { pathEnv: env.PATH, delimiter: ':', separator: '/', exists, extraDirs: ['/usr/bin', '/bin', '/usr/local/bin'] });
		const pkg = found ?? DISTRO_PKG[distro] ?? 'none';
		const info: PlatformInfo = {
			platform: 'linux',
			distro,
			distroVersion: osRelease.versionId,
			osVersion: osRelease.versionId,
			arch,
			shell: shellKind(inputs.shell ?? env.SHELL) ?? 'bash',
			pkg,
		};
		if (wsl) {
			info.wsl = true;
		}
		return info;
	}
	return { platform: 'other', rawPlatform: safeToken(raw), arch, shell: shellKind(inputs.shell ?? env.SHELL), pkg: 'none' };
}

function windowsShell(env: Record<string, string | undefined>): ShellKind | undefined {
	const fromShell = shellKind(env.SHELL);
	if (fromShell) {
		return fromShell;
	}
	// cmd.exe sets PROMPT for its children. PowerShell does not. PSModulePath is set in both.
	if (env.PROMPT) {
		return 'cmd';
	}
	if (env.PSModulePath) {
		return 'powershell';
	}
	return shellKind(env.ComSpec);
}

function detectPackageManager(table: Array<[string, string[]]>, options: FindOnPathOptions): string {
	return findInDirs(table, options) ?? 'none';
}

function findInDirs(table: Array<[string, string[]]>, options: FindOnPathOptions): string | undefined {
	for (const [manager, names] of table) {
		if (findOnPath(names, options)) {
			return manager;
		}
	}
	return undefined;
}

/** The OpenAI-style request `metadata` keys for the backend. Unknown values are left out. */
export function platformMetadata(info: PlatformInfo): Record<string, string> {
	const out: Record<string, string> = {};
	const put = (key: string, value: string | undefined) => {
		const text = value?.trim().toLowerCase();
		if (text && SAFE.test(text)) {
			out[key] = text;
		}
	};
	if (info.platform !== 'other') {
		put('platform', info.platform);
	}
	if (info.platform === 'linux') {
		put('distro', info.distro);
	}
	put('os_version', info.osVersion);
	put('arch', info.arch);
	put('shell', info.shell);
	put('pkg', info.pkg);
	if (info.wsl) {
		out.wsl = '1';
	}
	return out;
}

const SHELL_LABEL: Record<ShellKind, string> = {
	bash: 'bash', zsh: 'zsh', fish: 'fish', sh: 'sh', powershell: 'PowerShell', pwsh: 'PowerShell 7 (pwsh)', cmd: 'cmd.exe',
};

function platformLabel(info: PlatformInfo): string {
	const version = info.osVersion ? ` ${info.osVersion}` : '';
	if (info.platform === 'macos') {
		return `macOS${version}${info.arch ? ` (${info.arch})` : ''}`;
	}
	if (info.platform === 'windows') {
		return `Windows${version}${info.arch ? ` (${info.arch})` : ''}`;
	}
	if (info.platform === 'linux') {
		const distro = info.distro && info.distro !== 'unknown' ? (DISTRO_NAMES[info.distro] ?? info.distro) : undefined;
		const base = [...(distro ? ['Linux'] : []), ...(info.arch ? [info.arch] : [])].join(' ');
		const details = [...(base ? [base] : []), ...(info.wsl ? ['WSL'] : [])];
		const detail = details.length > 0 ? ` (${details.join(', ')})` : '';
		return `${distro ? `${distro}${version}` : 'Linux'}${detail}`;
	}
	return `${info.rawPlatform ?? 'unknown OS'}${info.arch ? ` (${info.arch})` : ''}`;
}

function shellRule(info: PlatformInfo): string {
	switch (info.shell) {
		case 'bash':
		case 'zsh':
		case 'sh':
			return `Use ${info.shell} syntax: single quotes for literals, && to chain, $NAME for env vars, / in paths.`;
		case 'fish':
			return 'Use fish syntax: set -x NAME value for env vars, && to chain, / in paths.';
		case 'powershell':
			return 'Use Windows PowerShell syntax: $env:NAME for env vars, ; to chain (not &&), backslashes in paths, cmdlets such as Get-ChildItem.';
		case 'pwsh':
			return 'Use PowerShell 7 syntax: $env:NAME for env vars, && or ; to chain, cmdlets such as Get-ChildItem, quote paths with spaces.';
		case 'cmd':
			return 'Use cmd.exe syntax: %NAME% for env vars, set NAME=value, && to chain, backslashes in paths, double quotes.';
		default:
			return info.platform === 'windows'
				? 'The shell is not known: name the shell (PowerShell or cmd) your command is written for.'
				: 'The shell is not known: write portable POSIX sh and name any bash-only syntax.';
	}
}

function packageRule(info: PlatformInfo): string | undefined {
	if (!info.pkg) {
		return undefined;
	}
	if (info.pkg === 'none') {
		return 'No package manager was found: say how to install a tool instead of assuming one.';
	}
	return `Prefer ${info.pkg} for installing tools.`;
}

/** A compact block for the system prompt. At most 6 lines. The first line is the sentinel the backend looks for. */
export function platformNote(info: PlatformInfo): string {
	const shell = info.shell ? `, shell ${SHELL_LABEL[info.shell]}` : '';
	const pkg = info.pkg && info.pkg !== 'none' ? `, package manager ${info.pkg}` : '';
	const lines: Array<string | undefined> = [
		`Terminal platform: ${platformLabel(info)}${shell}${pkg}`,
		'Give terminal commands for this platform only. Do not mix macOS, Linux and Windows commands (brew vs apt vs winget, ls vs dir, forward vs back slashes in paths).',
		shellRule(info),
		packageRule(info),
		'If a command is platform specific and you are unsure it fits here, say so.',
	];
	if (info.wsl) {
		lines.push('Commands run in the Linux distro under WSL. Windows drives are under /mnt (for example /mnt/c).');
	}
	return lines.filter((line): line is string => line !== undefined).join('\n');
}
