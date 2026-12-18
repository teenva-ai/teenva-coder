import { existsSync } from 'node:fs';
import { findOnPath, type ShellKind } from './platform-info.ts';

/** The program that runs one agent command, and the shell the model must write for. */
export interface TerminalShell {
	file: string;
	/** Arguments before the command text is added. */
	args: string[];
	/** The command text goes after `args` as one argument. */
	kind: ShellKind;
	/** Windows only: cmd needs its command line passed as written. */
	verbatim?: boolean;
}

export interface TerminalShellInputs {
	platform: NodeJS.Platform;
	pathEnv: string | undefined;
	exists: (path: string) => boolean;
	delimiter?: string;
	separator?: string;
}

/**
 * Commands run with `sh -c` on macOS and Linux, so the model is told `sh`, not the user's login shell:
 * a bash-only line would fail under dash on Ubuntu. On Windows there is no `sh`, so PowerShell 7,
 * then Windows PowerShell, then cmd.exe, whichever is found first. The platform note names the same kind.
 */
export function chooseTerminalShell(inputs?: Partial<TerminalShellInputs>): TerminalShell {
	const platform = inputs?.platform ?? process.platform;
	if (platform !== 'win32') {
		return { file: 'sh', args: ['-c'], kind: 'sh' };
	}
	const found = findOnPath(['pwsh', 'powershell'], {
		pathEnv: inputs?.pathEnv ?? process.env.PATH ?? process.env.Path,
		delimiter: inputs?.delimiter ?? ';',
		separator: inputs?.separator ?? '\\',
		exists: inputs?.exists ?? existsSync,
		extensions: ['.exe'],
	});
	if (found === 'pwsh') {
		return { file: 'pwsh.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'], kind: 'pwsh' };
	}
	if (found === 'powershell') {
		return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'], kind: 'powershell' };
	}
	return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c'], kind: 'cmd', verbatim: true };
}
