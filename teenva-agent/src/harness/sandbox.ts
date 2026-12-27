import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MemoryHost } from '../memory-host.ts';
import type { TeenvaHost } from '../types.ts';
import { workspaceFilesOf, type BuildRunner } from './build-judge.ts';

/**
 * Runs the commands of a harness task for real, in a Docker container without network and without access to the home
 * folder. The code and the commands come from the model. Without a real result a task measures the harness instead of
 * the agent: a refused command or a test that always "passes" sends the model looking for other ways to check.
 */

/** Any local image with `sh`. It is never downloaded. Node comes from this machine. */
const image = () => process.env.TEENVA_HARNESS_SANDBOX_IMAGE?.trim() || 'node:20-bookworm-slim';
const NODE_ROOT = path.resolve(path.dirname(process.execPath), '..');
const SKIP = new Set(['node_modules', '__pycache__', '.git', '.pytest_cache']);
const MAX_MS = 60_000;
const CAPTURE = 200_000;
const OUTPUT_CLIP = 8_000;

export interface SandboxResult {
	exitCode: number;
	output: string;
	/** The files after the command. */
	files: Record<string, string>;
}

export async function runInSandbox(command: string, files: Readonly<Record<string, string>>, root: string, cwd: string, timeoutMs = MAX_MS): Promise<SandboxResult> {
	const dir = await mkdtemp(path.join(tmpdir(), 'teenva-sandbox-'));
	try {
		for (const [rel, content] of Object.entries(files)) {
			const target = path.resolve(dir, rel);
			if (target.startsWith(`${dir}${path.sep}`)) {
				await mkdir(path.dirname(target), { recursive: true });
				await writeFile(target, content, 'utf8');
			}
		}
		const result = await runContainer(command, dir, root, cwd, Math.min(timeoutMs, MAX_MS));
		return { ...result, files: await readTree(dir) };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function runContainer(command: string, dir: string, root: string, cwd: string, timeoutMs: number): Promise<{ exitCode: number; output: string }> {
	const name = `teenva-harness-${randomUUID().slice(0, 12)}`;
	const args = ['run', '--rm', '--name', name, '--pull', 'never', '--network', 'none', '--memory', '2g', '--pids-limit', '256', '--cap-drop', 'ALL',
		'--security-opt', 'no-new-privileges', '-u', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, '-e', 'HOME=/tmp', '-e', 'PYTHONDONTWRITEBYTECODE=1',
		'-v', `${NODE_ROOT}:/node:ro`, '-v', `${dir}:${root}`, '-w', cwd, '--entrypoint', 'sh', image(), '-c', `PATH=/node/bin:$PATH; ${command}`];
	return new Promise((resolve, reject) => {
		const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		let late = false;
		const push = (chunk: Buffer) => {
			if (output.length < CAPTURE) {
				output += chunk.toString('utf8');
			}
		};
		child.stdout.on('data', push);
		child.stderr.on('data', push);
		const timer = setTimeout(() => {
			late = true;
			spawn('docker', ['kill', name], { stdio: 'ignore' }).on('error', () => { });
		}, timeoutMs);
		child.on('error', error => {
			clearTimeout(timer);
			reject(new Error(`The harness sandbox needs Docker: ${error.message}`));
		});
		child.on('close', code => {
			clearTimeout(timer);
			// 125 is Docker's own failure, for example a missing image. Reporting it as a failed test would blame the model.
			if (code === 125 && !late) {
				reject(new Error(`The harness sandbox did not start: ${output.slice(0, 300)}`));
				return;
			}
			resolve(late ? { exitCode: 124, output: `${output}\n[timed out after ${timeoutMs} ms]` } : { exitCode: code ?? 1, output });
		});
	});
}

async function readTree(dir: string, prefix = '', out: Record<string, string> = {}): Promise<Record<string, string>> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.isDirectory() && !SKIP.has(entry.name)) {
			await readTree(path.join(dir, entry.name), `${prefix}${entry.name}/`, out);
		} else if (entry.isFile()) {
			out[prefix + entry.name] = await readFile(path.join(dir, entry.name), 'utf8');
		}
	}
	return out;
}

/** Sends the terminal and `run_tests` of an in-memory workspace to the sandbox, and takes its file changes back. */
export function useSandbox(host: MemoryHost): void {
	const root = host.workspaceRoot;
	const run = async (command: string, cwd?: string, timeoutMs?: number) => {
		const folder = path.resolve(root, cwd || '.');
		const before = workspaceFilesOf(host);
		const result = await runInSandbox(command, before, root, folder === root || folder.startsWith(`${root}/`) ? folder : root, timeoutMs);
		for (const [rel, content] of Object.entries(result.files)) {
			if (before[rel] !== content) {
				host.files.set(path.resolve(root, rel), content);
			}
		}
		for (const rel of Object.keys(before)) {
			if (!(rel in result.files)) {
				host.files.delete(path.resolve(root, rel));
			}
		}
		return { exitCode: result.exitCode, output: result.output.slice(-OUTPUT_CLIP) };
	};
	host.runCommand = async (command, cwd, options) => {
		host.commands.push(command);
		return run(command, cwd, options?.timeoutMs);
	};
	const target: TeenvaHost = host;
	target.runArgv = async (file, args, cwd) => {
		if (file === 'git') {
			return { exitCode: 128, output: 'fatal: not a git repository' };
		}
		const command = [file, ...args].map(part => `'${part.replaceAll('\'', '\'\\\'\'')}'`).join(' ');
		host.commands.push(command);
		return run(command, cwd);
	};
}

export const sandboxBuildRunner: BuildRunner = async input => {
	const { exitCode, output } = await runInSandbox(input.command, input.files, '/repo', '/repo', input.timeoutMs);
	return { exitCode, output };
};
