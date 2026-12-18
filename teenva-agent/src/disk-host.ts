import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { BrowserSession, browserToolEnabled } from './browser-session.ts';
import { detectPlatform, type PlatformInfo } from './platform-info.ts';
import { chooseTerminalShell } from './terminal-shell.ts';
import { TerminalBook, type TerminalRunOptions } from './terminal-sessions.ts';
import type { BrowserRequest, BrowserResult, Diagnostic, TeenvaHost } from './types.ts';
import { addGitWorktree, removeGitWorktree } from './worktree.ts';

const execFileAsync = promisify(execFile);
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'build']);
const MAX_LIST = 200;

/** Filesystem host for the CLI. Paths outside the root are refused. */
export class DiskHost implements TeenvaHost {
	readonly workspaceRoot: string;
	private checkpoints = new Map<string, Map<string, string | null>>();
	private checkpointCount = 0;
	private terminals = new TerminalBook();
	private browserSession: BrowserSession | undefined;
	private browserExitHook = false;
	/** The platform with the shell that really runs the commands, so the model writes for it. */
	readonly platform: PlatformInfo = { ...detectPlatform(), shell: chooseTerminalShell().kind };

	constructor(workspaceRoot: string) {
		this.workspaceRoot = path.resolve(workspaceRoot);
	}

	async browser(request: BrowserRequest): Promise<BrowserResult> {
		if (!browserToolEnabled()) {
			return { output: 'browser failed: turned off (TEENVA_BROWSER=0)' };
		}
		this.browserSession ??= new BrowserSession();
		if (!this.browserExitHook) {
			this.browserExitHook = true;
			const close = () => {
				void this.browserSession?.close();
			};
			process.once('exit', close);
			process.once('SIGINT', close);
			process.once('SIGTERM', close);
		}
		return this.browserSession.run(request);
	}

	async readFile(filePath: string): Promise<string> {
		return readFile(this.inside(filePath), 'utf8');
	}

	async readBytes(filePath: string): Promise<Uint8Array> {
		return readFile(this.inside(filePath));
	}

	async writeFile(filePath: string, content: string): Promise<void> {
		const target = this.inside(filePath);
		if (content === '') {
			await rm(target, { force: true });
			return;
		}
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, content, 'utf8');
	}

	async writeBytes(filePath: string, bytes: Uint8Array): Promise<void> {
		const target = this.inside(filePath);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, bytes);
	}

	async fileExists(filePath: string): Promise<boolean> {
		try {
			await readFile(this.inside(filePath));
			return true;
		} catch {
			return false;
		}
	}

	async deleteFile(filePath: string): Promise<void> {
		await rm(this.inside(filePath), { force: true });
	}

	async listFiles(): Promise<Array<{ path: string; content: string }>> {
		const found: Array<{ path: string; content: string }> = [];
		await walk(this.workspaceRoot, found);
		return found;
	}

	async search(input: { query: string; glob?: string; path?: string }): Promise<string> {
		if (input.path) {
			try {
				const target = this.inside(input.path);
				const content = await readFile(target, 'utf8');
				return searchLines(path.relative(this.workspaceRoot, target), content, input.query);
			} catch {
				// A directory, or a missing file, falls through to the workspace walk.
			}
		}
		const files = await this.listFiles();
		const hits: string[] = [];
		for (const file of files) {
			if (input.path && !file.path.includes(input.path)) {
				continue;
			}
			if (input.glob && !file.path.endsWith(input.glob.replace('*', ''))) {
				continue;
			}
			const lines = file.content.split('\n');
			for (let index = 0; index < lines.length && hits.length < 80; index++) {
				if (lines[index].includes(input.query)) {
					hits.push(`${path.relative(this.workspaceRoot, file.path)}:${index + 1}: ${lines[index].trim()}`);
				}
			}
		}
		return hits.length > 0 ? hits.join('\n') : 'No matches.';
	}

	async runArgv(file: string, args: string[], cwd: string, options?: { timeoutMs?: number }): Promise<{ exitCode: number; output: string }> {
		const directory = this.inside(cwd || this.workspaceRoot, true);
		const timeout = options?.timeoutMs ? Math.min(Math.max(options.timeoutMs, 1_000), 600_000) : 60_000;
		try {
			const result = await execFileAsync(file, args, { cwd: directory, timeout, maxBuffer: options?.timeoutMs ? 4_000_000 : 500_000 });
			return { exitCode: 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
		} catch (error) {
			const failure = commandFailure(error);
			const killed = asRecord(error)?.killed === true;
			return killed ? { exitCode: failure.exitCode, output: `${failure.output}\n[timed out after ${timeout} ms]` } : failure;
		}
	}

	async runCommand(command: string, cwd: string, options?: TerminalRunOptions): Promise<{ exitCode: number; output: string; sessionId?: string }> {
		const directory = this.inside(cwd || this.workspaceRoot, true);
		return this.terminals.run(command, directory, options);
	}

	async readTerminal(sessionId: string): Promise<{ running: boolean; output: string } | undefined> {
		return this.terminals.read(sessionId);
	}

	async killTerminal(sessionId: string): Promise<string | undefined> {
		return this.terminals.kill(sessionId);
	}

	async createWorktree(label: string): Promise<TeenvaHost> {
		const dir = await addGitWorktree(this.workspaceRoot, label);
		return new DiskHost(dir);
	}

	async removeWorktree(host: TeenvaHost): Promise<void> {
		await removeGitWorktree(this.workspaceRoot, host.workspaceRoot);
	}

	async checkpoint(): Promise<string> {
		this.checkpointCount += 1;
		const id = `cp-${this.checkpointCount}`;
		const files = await this.listFiles();
		const snapshot = new Map<string, string | null>();
		for (const file of files) {
			snapshot.set(file.path, file.content);
		}
		this.checkpoints.set(id, snapshot);
		return id;
	}

	async restore(checkpointId: string): Promise<void> {
		const snapshot = this.checkpoints.get(checkpointId);
		if (!snapshot) {
			throw new Error(`unknown checkpoint ${checkpointId}`);
		}
		const current = await this.listFiles();
		for (const file of current) {
			if (!snapshot.has(file.path)) {
				await rm(file.path, { force: true });
			}
		}
		for (const [filePath, content] of snapshot) {
			if (content === null) {
				await rm(filePath, { force: true });
				continue;
			}
			await mkdir(path.dirname(filePath), { recursive: true });
			await writeFile(filePath, content, 'utf8');
		}
	}

	async getDiagnostics(): Promise<Diagnostic[]> {
		return [];
	}

	private inside(filePath: string, allowRoot = false): string {
		const target = path.resolve(this.workspaceRoot, filePath);
		const relative = path.relative(this.workspaceRoot, target);
		if (relative.startsWith('..') || path.isAbsolute(relative) || (relative === '' && !allowRoot)) {
			throw new Error(`path is outside the workspace: ${filePath}`);
		}
		return target;
	}
}

async function walk(directory: string, found: Array<{ path: string; content: string }>): Promise<void> {
	if (found.length >= MAX_LIST) {
		return;
	}
	const entries = await readdir(directory, { withFileTypes: true });
	for (const entry of entries) {
		if (found.length >= MAX_LIST) {
			return;
		}
		if (SKIP_DIRS.has(entry.name)) {
			continue;
		}
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			await walk(full, found);
			continue;
		}
		if (!entry.isFile()) {
			continue;
		}
		try {
			found.push({ path: full, content: await readFile(full, 'utf8') });
		} catch {
			continue;
		}
	}
}

function searchLines(filePath: string, content: string, query: string): string {
	const hits: string[] = [];
	const lines = content.split('\n');
	for (let index = 0; index < lines.length && hits.length < 80; index++) {
		if (lines[index].includes(query)) {
			hits.push(`${filePath}:${index + 1}: ${lines[index].trim()}`);
		}
	}
	return hits.length > 0 ? hits.join('\n') : 'No matches.';
}

function commandFailure(error: unknown): { exitCode: number; output: string } {
	const record = asRecord(error);
	const stdout = typeof record?.stdout === 'string' ? record.stdout : '';
	const stderr = typeof record?.stderr === 'string' ? record.stderr : '';
	const status = typeof record?.code === 'number' ? record.code : 1;
	return { exitCode: status, output: `${stdout}${stderr}` };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value));
	}
	return undefined;
}
