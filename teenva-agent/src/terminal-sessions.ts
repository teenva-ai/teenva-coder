import { spawn, type ChildProcess } from 'node:child_process';
import { chooseTerminalShell } from './terminal-shell.ts';

export const DEFAULT_TERMINAL_TIMEOUT_MS = 120_000;
export const MAX_TERMINAL_TIMEOUT_MS = 600_000;
const MAX_OUTPUT = 500_000;

export interface TerminalRunOptions {
	timeoutMs?: number;
	background?: boolean;
}

export interface TerminalRunResult {
	exitCode: number;
	output: string;
	sessionId?: string;
}

interface Session {
	id: string;
	child: ChildProcess;
	chunks: string[];
	size: number;
	running: boolean;
	exitCode: number | null;
	timedOut: boolean;
}

/** Foreground commands stop at the timeout. Background commands stay until kill_terminal. */
export class TerminalBook {
	private sessions = new Map<string, Session>();
	private next = 1;
	private foreground = new Set<ChildProcess>();

	run(command: string, cwd: string, options?: TerminalRunOptions): Promise<TerminalRunResult> {
		const timeoutMs = clampTimeout(options?.timeoutMs);
		const id = `term-${this.next++}`;
		const shell = chooseTerminalShell();
		const child = spawn(shell.file, [...shell.args, command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsVerbatimArguments: shell.verbatim });
		const session: Session = { id, child, chunks: [], size: 0, running: true, exitCode: null, timedOut: false };
		const push = (chunk: Buffer) => {
			if (session.size >= MAX_OUTPUT) {
				return;
			}
			const text = chunk.toString('utf8');
			session.chunks.push(text);
			session.size += text.length;
		};
		child.stdout?.on('data', push);
		child.stderr?.on('data', push);
		child.on('close', code => {
			session.running = false;
			session.exitCode = code;
		});
		if (options?.background) {
			this.sessions.set(id, session);
			return Promise.resolve({ exitCode: 0, output: '', sessionId: id });
		}
		this.foreground.add(child);
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				session.timedOut = true;
				stopProcess(child, 'SIGTERM');
				setTimeout(() => {
					if (session.running) {
						stopProcess(child, 'SIGKILL');
					}
				}, 400);
			}, timeoutMs);
			child.on('close', code => {
				clearTimeout(timer);
				this.foreground.delete(child);
				const note = session.timedOut ? `\n[stopped after ${timeoutMs} ms]` : '';
				resolve({
					exitCode: session.timedOut ? 124 : (code ?? 1),
					output: `${session.chunks.join('')}${note}`,
				});
			});
		});
	}

	/** Stops the commands someone waits for. Background commands go on. */
	stopForeground(): void {
		for (const child of this.foreground) {
			stopProcess(child, 'SIGTERM');
		}
	}

	read(sessionId: string): { running: boolean; output: string } | undefined {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return undefined;
		}
		const output = session.chunks.join('');
		session.chunks = [];
		session.size = 0;
		return { running: session.running, output };
	}

	kill(sessionId: string): string | undefined {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return undefined;
		}
		if (session.running) {
			stopProcess(session.child, 'SIGTERM');
		}
		const output = session.chunks.join('');
		this.sessions.delete(sessionId);
		return output;
	}
}

function stopProcess(child: ChildProcess, signal: NodeJS.Signals): void {
	if (child.pid) {
		try {
			process.kill(-child.pid, signal);
			return;
		} catch {
			// The process group is already gone. Fall through to the child.
		}
	}
	child.kill(signal);
}

export function clampTimeout(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value) || value <= 0) {
		return DEFAULT_TERMINAL_TIMEOUT_MS;
	}
	return Math.min(MAX_TERMINAL_TIMEOUT_MS, Math.max(1_000, Math.floor(value)));
}
