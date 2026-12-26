import type { PlatformInfo } from './platform-info.ts';
import { searchGlobMatches } from './search-glob.ts';
import type { BrowserRequest, BrowserResult, Diagnostic, TeenvaHost } from './types.ts';

/** In-memory workspace for tests and for hosts that have not mounted a disk. */
export class MemoryHost implements TeenvaHost {
	readonly files = new Map<string, string>();
	readonly bytes = new Map<string, Uint8Array>();
	readonly commands: string[] = [];
	readonly argv: Array<{ file: string; args: string[] }> = [];
	argvResults: Array<{ exitCode: number; output: string }> = [];
	readonly checkpoints = new Map<string, Map<string, string>>();
	diagnostics: Diagnostic[] = [];
	platform?: PlatformInfo;
	/** Optional headless browser (harness fake or Playwright). */
	browser?: (request: BrowserRequest) => Promise<BrowserResult>;
	private checkpointCount = 0;

	readonly workspaceRoot: string;

	constructor(workspaceRoot: string) {
		this.workspaceRoot = workspaceRoot;
	}

	async readBytes(filePath: string): Promise<Uint8Array> {
		const found = this.bytes.get(filePath);
		if (!found) {
			throw new Error(`file not found: ${filePath}`);
		}
		return found;
	}

	async writeBytes(filePath: string, bytes: Uint8Array): Promise<void> {
		this.bytes.set(filePath, bytes);
	}

	async readFile(filePath: string): Promise<string> {
		const content = this.files.get(filePath);
		if (content === undefined) {
			throw new Error(`file not found: ${filePath}`);
		}
		return content;
	}

	async writeFile(filePath: string, content: string): Promise<void> {
		if (content === '') {
			this.files.delete(filePath);
			return;
		}
		this.files.set(filePath, content);
	}

	async fileExists(filePath: string): Promise<boolean> {
		return this.files.has(filePath);
	}

	async deleteFile(filePath: string): Promise<void> {
		this.files.delete(filePath);
	}

	async listFiles(): Promise<Array<{ path: string; content: string }>> {
		return [...this.files.entries()].map(([filePath, content]) => ({ path: filePath, content }));
	}

	async search(input: { query: string; glob?: string; path?: string }): Promise<string> {
		const hits: string[] = [];
		for (const [filePath, content] of this.files) {
			if (input.path && !filePath.includes(input.path)) {
				continue;
			}
			if (input.glob && !searchGlobMatches(this.workspaceRoot, filePath, input.glob)) {
				continue;
			}
			const lines = content.split('\n');
			for (let i = 0; i < lines.length; i++) {
				if (lines[i].includes(input.query)) {
					hits.push(`${filePath}:${i + 1}: ${lines[i]}`);
				}
			}
		}
		if (hits.length === 0) {
			return 'No matches.';
		}
		return hits.slice(0, 100).join('\n');
	}

	commandResults: Array<{ exitCode: number; output: string }> = [];

	async runCommand(
		command: string,
		_cwd?: string,
		_options?: { timeoutMs?: number; background?: boolean },
	): Promise<{ exitCode: number; output: string; sessionId?: string }> {
		this.commands.push(command);
		return this.commandResults.shift() ?? { exitCode: 0, output: '' };
	}

	async runArgv(file: string, args: string[]): Promise<{ exitCode: number; output: string }> {
		this.argv.push({ file, args: [...args] });
		return this.argvResults.shift() ?? { exitCode: 0, output: '' };
	}

	async checkpoint(): Promise<string> {
		this.checkpointCount++;
		const id = `cp-${this.checkpointCount}`;
		this.checkpoints.set(id, new Map(this.files));
		return id;
	}

	async createWorktree(label: string): Promise<TeenvaHost> {
		const root = `${this.workspaceRoot}-wt-${label}`;
		const child = new MemoryHost(root);
		for (const [filePath, content] of this.files) {
			const relative = filePath.startsWith(this.workspaceRoot) ? filePath.slice(this.workspaceRoot.length) : filePath;
			child.files.set(`${root}${relative}`, content);
		}
		return child;
	}

	async restore(checkpointId: string): Promise<void> {
		const snapshot = this.checkpoints.get(checkpointId);
		if (!snapshot) {
			throw new Error(`unknown checkpoint ${checkpointId}`);
		}
		this.files.clear();
		for (const [filePath, content] of snapshot) {
			this.files.set(filePath, content);
		}
	}

	async getDiagnostics(): Promise<Diagnostic[]> {
		return this.diagnostics;
	}
}
