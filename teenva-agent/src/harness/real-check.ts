import { isCheckCommand } from '../verification.ts';
import { tempDirBuildRunner, type BuildRunner } from './build-judge.ts';

const TIMEOUT_MS = 60_000;
const OUTPUT_CLIP = 8_000;
/** Optional tail of a check command that only shortens its output. */
const HARMLESS_TAIL = /\s*(?:2>&1)?\s*(?:\|\s*(?:tail|head)(?:\s+-n?\s*\d+|\s+-\d+)?)?\s*$/;
const SHELL_SYNTAX = /[;&|<>`$\n\\]/;

/** The command to run when it is one plain test, build or type check, without shell syntax. Undefined refuses it. */
export function realCheckCommand(command: string, workspaceRoot: string): string | undefined {
	let plain = command.trim();
	// A model often changes to the workspace first. The copy already is the working directory.
	const cd = /^cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*/.exec(plain);
	if (cd && cd[1]!.replace(/^["']|["']$/g, '').replace(/\/$/, '') === workspaceRoot) {
		plain = plain.slice(cd[0].length);
	}
	plain = plain.replace(HARMLESS_TAIL, '');
	return !SHELL_SYNTAX.test(plain) && isCheckCommand(plain) ? plain : undefined;
}

/** Runs a check of a harness task for real, on a temporary copy of its in-memory files. */
export async function runRealCheck(
	command: string,
	files: Record<string, string>,
	workspaceRoot: string,
	runner: BuildRunner = tempDirBuildRunner,
): Promise<{ exitCode: number; output: string }> {
	const plain = realCheckCommand(command, workspaceRoot);
	if (!plain) {
		return { exitCode: 126, output: 'Only the test, build and type check commands of this project can run here. Use the file tools to read, search and edit.' };
	}
	const result = await runner({ command: plain, cwd: workspaceRoot, files, timeoutMs: TIMEOUT_MS });
	return { exitCode: result.exitCode, output: result.output.slice(-OUTPUT_CLIP) };
}
