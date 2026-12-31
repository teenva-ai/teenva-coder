import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { BrowserSession, browserToolEnabled } from './browser-session.ts';
import { hasGeneratedMarker, isGeneratedDir, leftOutNote, withIgnoreFile } from './build-dirs.ts';
import type { IgnoreRule } from './code-index/ignore.ts';
import { detectPlatform, type PlatformInfo } from './platform-info.ts';
import { searchGlobMatches } from './search-glob.ts';
import { isInsideRoots } from './workspace-boundary.ts';
import { workspaceStateDir } from './workspace-state.ts';
import { chooseTerminalShell } from './terminal-shell.ts';
import { TerminalBook, type CommandOutputEvent, type TerminalRunOptions } from './terminal-sessions.ts';
import type { BrowserRequest, BrowserResult, Diagnostic, TeenvaHost } from './types.ts';
import { addGitWorktree, removeGitWorktree } from './worktree.ts';

const execFileAsync = promisify(execFile);
const MAX_FILES = 50_000;
const MAX_FILE_BYTES = 2_000_000;
/** Text that one `listFiles` call may hold. */
const MAX_LISTED_BYTES = 300_000_000;
const MAX_CHECKPOINT_BYTES = 200_000_000;
const MAX_HITS = 80;
const MAX_HIT_CHARS = 400;
const HIT_NOTE = `Only the first ${MAX_HITS} matches are shown and there are more. Pass path or glob, or a more specific query.`;

interface SavedFile {
	bytes: Buffer;
	mtimeMs: number;
	size: number;
}

/** Filesystem host for the CLI. Paths outside the root and the extra folders are refused. */
export class DiskHost implements TeenvaHost {
	readonly workspaceRoot: string;
	readonly extraRoots: readonly string[];
	/** Files at each checkpoint. A file without saved bytes was too large to keep. */
	private checkpoints = new Map<string, { files: Map<string, SavedFile | undefined>; leftOut: Set<string>; complete: boolean }>();
	private saved = new Map<string, SavedFile>();
	private checkpointCount = 0;
	private terminals = new TerminalBook();
	private browserSession: BrowserSession | undefined;
	private browserExitHook = false;
	/** The platform with the shell that really runs the commands, so the model writes for it. */
	readonly platform: PlatformInfo = { ...detectPlatform(), shell: chooseTerminalShell().kind };
	/** Hears about commands of a tool call while they run. A background command goes on after its tool call. */
	onCommandOutput?: (event: CommandOutputEvent) => void;

	constructor(workspaceRoot: string, extraRoots: readonly string[] = []) {
		this.workspaceRoot = path.resolve(workspaceRoot);
		this.extraRoots = extraRoots.map(folder => path.resolve(folder));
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
		await this.beforeChange(target);
		if (content === '') {
			await rm(target, { force: true });
			return;
		}
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, content, 'utf8');
	}

	async writeBytes(filePath: string, bytes: Uint8Array): Promise<void> {
		const target = this.inside(filePath);
		await this.beforeChange(target);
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
		const target = this.inside(filePath);
		await this.beforeChange(target);
		await rm(target, { force: true });
	}

	/** Every text file with its content. Binary files and files over 2 MB are left out. */
	async listFiles(): Promise<Array<{ path: string; content: string }>> {
		const found: Array<{ path: string; content: string }> = [];
		let bytes = 0;
		for await (const file of workspaceFiles(this.workspaceRoot, this.workspaceRoot)) {
			if (found.length >= MAX_FILES || bytes >= MAX_LISTED_BYTES) {
				break;
			}
			const text = await readText(file);
			if (text && text !== 'too large') {
				bytes += text.content.length;
				found.push({ path: file, content: text.content });
			}
		}
		return found;
	}

	async listPaths(): Promise<string[]> {
		const found: string[] = [];
		for await (const file of workspaceFiles(this.workspaceRoot, this.workspaceRoot)) {
			found.push(file);
		}
		return found;
	}

	async search(input: { query: string; glob?: string; path?: string }): Promise<string> {
		const hits: string[] = [];
		let start = this.workspaceRoot;
		let scope = input.path;
		if (input.path) {
			try {
				const target = this.inside(input.path, true);
				const info = await stat(target);
				if (info.isFile()) {
					const complete = addHits(hits, path.relative(this.workspaceRoot, target), await readFile(target, 'utf8'), input.query);
					return searchReport(hits, complete ? [] : [HIT_NOTE]);
				}
				start = target;
				scope = undefined;
			} catch {
				// Not a path in the workspace, so it only filters the paths below.
			}
		}
		if (input.glob && start === this.workspaceRoot) {
			start = await namedFolder(this.workspaceRoot, input.glob);
		}
		let searched = 0;
		let tooLarge = 0;
		const leftOut: string[] = [];
		for await (const file of workspaceFiles(start, this.workspaceRoot, folder => leftOut.push(relativePath(this.workspaceRoot, folder)))) {
			const relative = path.relative(this.workspaceRoot, file);
			if ((scope && !file.includes(scope)) || (input.glob && !searchGlobMatches(this.workspaceRoot, file, input.glob))) {
				continue;
			}
			if (searched >= MAX_FILES) {
				return searchReport(hits, [`Search stopped after ${MAX_FILES} files, so later files were not searched. Pass path or glob to narrow it.`]);
			}
			const text = await readText(file);
			if (text === 'too large') {
				tooLarge++;
				continue;
			}
			searched++;
			if (text && !addHits(hits, relative, text.content, input.query)) {
				return searchReport(hits, [HIT_NOTE]);
			}
		}
		const note = hits.length === 0 ? leftOutNote(leftOut) : '';
		return searchReport(hits, [...(tooLarge > 0 ? [`Not searched: ${tooLarge} file(s) over ${MAX_FILE_BYTES / 1_000_000} MB.`] : []), ...(note ? [note] : [])]);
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
		return this.terminals.run(command, directory, options, this.onCommandOutput);
	}

	async readTerminal(sessionId: string): Promise<{ running: boolean; output: string } | undefined> {
		return this.terminals.read(sessionId);
	}

	/** Stops the running command, for a host whose user pressed Stop. */
	stopCommands(): void {
		this.terminals.stopForeground();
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

	/**
	 * Remembers every file. The bytes of files up to 2 MB are kept, within a total budget, and are shared by checkpoints
	 * while a file does not change. A file that is not kept is saved when a tool of this host is about to change it.
	 */
	async checkpoint(): Promise<string> {
		this.checkpointCount += 1;
		const id = `cp-${this.checkpointCount}`;
		const files = new Map<string, SavedFile | undefined>();
		let complete = true;
		let kept = 0;
		const leftOut = new Set<string>();
		for await (const file of workspaceFiles(this.workspaceRoot, this.workspaceRoot, folder => leftOut.add(folder))) {
			if (files.size >= MAX_FILES) {
				complete = false;
				break;
			}
			const saved = await this.save(file, MAX_CHECKPOINT_BYTES - kept);
			kept += saved?.bytes.length ?? 0;
			files.set(file, saved);
		}
		this.checkpoints.set(id, { files, leftOut, complete });
		return id;
	}

	/** Puts changed files back and removes new ones. A file whose old content is unknown is left as it is, never deleted. */
	async restore(checkpointId: string): Promise<void> {
		const checkpoint = this.checkpoints.get(checkpointId);
		if (!checkpoint) {
			throw new Error(`unknown checkpoint ${checkpointId}`);
		}
		if (checkpoint.complete) {
			for await (const file of workspaceFiles(this.workspaceRoot, this.workspaceRoot, undefined, checkpoint.leftOut)) {
				if (!checkpoint.files.has(file)) {
					await rm(file, { force: true });
				}
			}
		}
		for (const [file, saved] of checkpoint.files) {
			if (saved && !(await readFile(file).catch(() => undefined))?.equals(saved.bytes)) {
				await mkdir(path.dirname(file), { recursive: true });
				await writeFile(file, saved.bytes);
			}
		}
	}

	/** The bytes of a file, reused when it did not change since the last time. Undefined when it is larger than the budget. */
	private async save(file: string, budget: number): Promise<SavedFile | undefined> {
		try {
			const info = await stat(file);
			const known = this.saved.get(file);
			if (known && known.mtimeMs === info.mtimeMs && known.size === info.size) {
				return known;
			}
			if (info.size > Math.min(MAX_FILE_BYTES, budget)) {
				return undefined;
			}
			const saved = { bytes: await readFile(file), mtimeMs: info.mtimeMs, size: info.size };
			this.saved.set(file, saved);
			return saved;
		} catch {
			return undefined;
		}
	}

	/** Called before a tool of this host changes `file`: keeps the bytes for checkpoints that have none. */
	private async beforeChange(file: string): Promise<void> {
		this.saved.delete(file);
		const missing = [...this.checkpoints.values()].filter(checkpoint => checkpoint.files.has(file) && !checkpoint.files.get(file));
		const bytes = missing.length > 0 ? await readFile(file).catch(() => undefined) : undefined;
		if (bytes) {
			missing.forEach(checkpoint => checkpoint.files.set(file, { bytes, mtimeMs: 0, size: bytes.length }));
		}
	}

	async getDiagnostics(): Promise<Diagnostic[]> {
		return [];
	}

	private inside(filePath: string, allowRoot = false): string {
		const target = path.resolve(this.workspaceRoot, filePath);
		const roots = [this.workspaceRoot, ...this.extraRoots, workspaceStateDir(this.workspaceRoot)];
		if (!isInsideRoots(roots, target) || (!allowRoot && roots.includes(target))) {
			throw new Error(`path is outside the workspace: ${filePath}`);
		}
		return target;
	}
}

/**
 * Files of the workspace without build output and installed packages, in a stable order, one at a time. A folder that cannot be read is skipped.
 * `onLeftOut` hears about every folder that is left out. Folders in `alwaysLeaveOut` are never entered. A start inside a generated folder was
 * asked for, so everything in it is returned except nested packages.
 */
/** The agent's own logs and search index. Both hold words from the request, and the index has files too large to search. */
const OWN_FOLDERS = new Set(['.teenva/sessions', '.teenva/index']);

async function* workspaceFiles(start: string, root: string, onLeftOut?: (folder: string) => void, alwaysLeaveOut?: ReadonlySet<string>): AsyncGenerator<string> {
	const above = await rulesAbove(start, root);
	yield* walk(start, above.rules, true);

	async function* walk(directory: string, inherited: readonly IgnoreRule[], isStart = false): AsyncGenerator<string> {
		const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
		const names = entries.map(entry => entry.name);
		if (!isStart && !above.generated && hasGeneratedMarker(names)) {
			onLeftOut?.(directory);
			return;
		}
		const rules = await addIgnoreFile(inherited, directory, root, names);
		entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const entry of entries) {
			const full = path.join(directory, entry.name);
			if (entry.isFile()) {
				yield full;
			} else if (entry.isDirectory() && !OWN_FOLDERS.has(relativePath(root, full))) {
				const generated = above.generated ? entry.name === 'node_modules' || entry.name === '.git' : isGeneratedDir(entry.name, relativePath(root, full), names, rules);
				if (generated || alwaysLeaveOut?.has(full)) {
					onLeftOut?.(full);
				} else {
					yield* walk(full, rules);
				}
			}
		}
	}
}

/** The `.gitignore` rules of the folders from the root down to `start`, and whether `start` is inside a generated folder. */
async function rulesAbove(start: string, root: string): Promise<{ rules: readonly IgnoreRule[]; generated: boolean }> {
	let rules: readonly IgnoreRule[] = [];
	let folder = root;
	for (const name of start === root ? [] : path.relative(root, start).split(path.sep)) {
		const names = await readdir(folder).catch(() => []);
		rules = await addIgnoreFile(rules, folder, root, names);
		folder = path.join(folder, name);
		if (isGeneratedDir(name, relativePath(root, folder), names, rules) || hasGeneratedMarker(await readdir(folder).catch(() => []))) {
			return { rules, generated: true };
		}
	}
	return { rules, generated: false };
}

async function addIgnoreFile(rules: readonly IgnoreRule[], directory: string, root: string, names: readonly string[]): Promise<readonly IgnoreRule[]> {
	const text = names.includes('.gitignore') ? await readFile(path.join(directory, '.gitignore'), 'utf8').catch(() => '') : '';
	return text ? withIgnoreFile(rules, text, relativePath(root, directory)) : rules;
}

/** The folder that a glob such as `.next/server/**` names before its first wildcard. The root when there is none. */
async function namedFolder(root: string, glob: string): Promise<string> {
	const plain = glob.replace(/\\/g, '/').trim();
	const parts = (plain.startsWith(`${root}/`) ? plain.slice(root.length + 1) : plain).replace(/^(?:\.?\/)+/, '').split('/');
	const wildcard = parts.findIndex(part => /[*?{]/.test(part));
	const folder = path.join(root, ...(wildcard < 0 ? parts : parts.slice(0, wildcard)));
	const isFolder = isInsideRoots([root], folder) && await stat(folder).then(info => info.isDirectory(), () => false);
	return isFolder && (await rulesAbove(folder, root)).generated ? folder : root;
}

function relativePath(root: string, full: string): string {
	return path.relative(root, full).split(path.sep).join('/');
}

/** The text of a file. Undefined for a binary or unreadable file. */
async function readText(file: string): Promise<{ content: string } | 'too large' | undefined> {
	try {
		if ((await stat(file)).size > MAX_FILE_BYTES) {
			return 'too large';
		}
		const bytes = await readFile(file);
		return bytes.subarray(0, 8_000).includes(0) ? undefined : { content: bytes.toString('utf8') };
	} catch {
		return undefined;
	}
}

/** Adds the matching lines of one file. False when there are more matches than a search returns. */
function addHits(hits: string[], filePath: string, content: string, query: string): boolean {
	const lines = content.split('\n');
	for (let index = 0; index < lines.length; index++) {
		const at = lines[index]!.indexOf(query);
		if (at < 0) {
			continue;
		}
		if (hits.length >= MAX_HITS) {
			return false;
		}
		const line = lines[index]!;
		const text = line.length > MAX_HIT_CHARS ? `...${line.slice(Math.max(0, at - 100), Math.max(0, at - 100) + MAX_HIT_CHARS)}...` : line.trim();
		hits.push(`${filePath}:${index + 1}: ${text}`);
	}
	return true;
}

function searchReport(hits: string[], notes: string[]): string {
	return [hits.length > 0 ? hits.join('\n') : 'No matches.', ...notes].join('\n');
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
