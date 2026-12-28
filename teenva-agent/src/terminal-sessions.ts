import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { chooseTerminalShell } from './terminal-shell.ts';

export const DEFAULT_TERMINAL_TIMEOUT_MS = 120_000;
export const MAX_TERMINAL_TIMEOUT_MS = 600_000;
const MAX_OUTPUT = 500_000;
/** Text that one command may send while it runs. */
const MAX_LIVE_OUTPUT = 500_000;
const LIVE_INTERVAL_MS = 100;
const LIVE_LIMIT_NOTE = '\n[The rest of the output is not shown live.]\n';

export interface TerminalRunOptions {
	timeoutMs?: number;
	background?: boolean;
	/** The tool call the command belongs to. Only such commands report their output while they run. */
	toolCallId?: string;
}

/** A piece of the life of a command: one `start`, any number of `data`, one `end`. */
export interface CommandOutputEvent {
	/** One id per command, also when a tool call runs several. */
	readonly commandId: string;
	readonly toolCallId: string;
	readonly command: string;
	readonly phase: 'start' | 'data' | 'end';
	/** New text of a `data` piece. */
	readonly text?: string;
	/** Known at the `end`, unless the command was stopped. */
	readonly exitCode?: number;
	readonly background?: boolean;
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
	/** Someone ended the command, so its exit code says nothing. */
	stopped: boolean;
}

/** Reports one command while it runs. Text is merged, so a busy command does not flood the listener. */
class LiveOutput {
	private readonly about: Pick<CommandOutputEvent, 'commandId' | 'toolCallId' | 'command' | 'background'>;
	private readonly listener: (event: CommandOutputEvent) => void;
	/** One per stream, because a character can be split over two chunks of the same stream. */
	private readonly decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
	private pending = '';
	private size = 0;
	private full = false;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(command: string, toolCallId: string, background: boolean, listener: (event: CommandOutputEvent) => void) {
		this.about = { commandId: randomUUID(), toolCallId, command, ...(background ? { background } : {}) };
		this.listener = listener;
		this.send({ phase: 'start' });
	}

	push(stream: 'stdout' | 'stderr', chunk: Buffer): void {
		if (!this.full) {
			this.add(this.decoders[stream].write(chunk));
		}
	}

	end(exitCode: number | undefined, note: string): void {
		this.add(this.decoders.stdout.end() + this.decoders.stderr.end());
		this.pending += note;
		this.flush();
		this.send({ phase: 'end', ...(exitCode === undefined ? {} : { exitCode }) });
	}

	private add(text: string): void {
		if (!text || this.full) {
			return;
		}
		let room = MAX_LIVE_OUTPUT - this.size;
		if (text.length > room) {
			this.full = true;
			// Do not cut a character that takes two code units.
			room -= /[\uD800-\uDBFF]/.test(text.charAt(room - 1)) ? 1 : 0;
			text = text.slice(0, room) + LIVE_LIMIT_NOTE;
		}
		this.size += text.length;
		this.pending += text;
		if (!this.timer) {
			this.timer = setTimeout(() => this.flush(), LIVE_INTERVAL_MS);
			(this.timer as unknown as { unref?: () => void }).unref?.();
		}
	}

	private flush(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		if (this.pending) {
			const text = this.pending;
			this.pending = '';
			this.send({ phase: 'data', text });
		}
	}

	private send(event: Pick<CommandOutputEvent, 'phase' | 'text' | 'exitCode'>): void {
		try {
			this.listener({ ...this.about, ...event });
		} catch {
			// A listener that fails must not break the command.
		}
	}
}

/** Foreground commands stop at the timeout. Background commands stay until kill_terminal. */
export class TerminalBook {
	private sessions = new Map<string, Session>();
	private next = 1;
	private foreground = new Set<Session>();

	/** `onOutput` hears about the command while it runs, when the options name a tool call. */
	run(command: string, cwd: string, options?: TerminalRunOptions, onOutput?: (event: CommandOutputEvent) => void): Promise<TerminalRunResult> {
		const timeoutMs = clampTimeout(options?.timeoutMs);
		const id = `term-${this.next++}`;
		const shell = chooseTerminalShell();
		const child = spawn(shell.file, [...shell.args, command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsVerbatimArguments: shell.verbatim });
		const session: Session = { id, child, chunks: [], size: 0, running: true, exitCode: null, timedOut: false, stopped: false };
		const live = onOutput && options?.toolCallId ? new LiveOutput(command, options.toolCallId, !!options.background, onOutput) : undefined;
		const push = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
			live?.push(stream, chunk);
			if (session.size >= MAX_OUTPUT) {
				return;
			}
			const text = chunk.toString('utf8');
			session.chunks.push(text);
			session.size += text.length;
		};
		let onDone: ((code: number | null, note: string) => void) | undefined;
		const done = (code: number | null) => {
			if (!session.running) {
				return;
			}
			session.running = false;
			session.exitCode = code;
			const note = session.timedOut ? `\n[stopped after ${timeoutMs} ms]` : '';
			live?.end(session.stopped ? undefined : session.timedOut ? 124 : (code ?? 1), note);
			onDone?.(code, note);
		};
		child.stdout?.on('data', (chunk: Buffer) => push('stdout', chunk));
		child.stderr?.on('data', (chunk: Buffer) => push('stderr', chunk));
		child.on('close', done);
		child.on('error', error => {
			// Without a pid the command never started, for example because its folder is gone.
			if (child.pid === undefined && session.running) {
				push('stderr', Buffer.from(error.message));
				done(null);
			}
		});
		if (options?.background) {
			this.sessions.set(id, session);
			return Promise.resolve({ exitCode: 0, output: '', sessionId: id });
		}
		this.foreground.add(session);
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
			onDone = (code, note) => {
				clearTimeout(timer);
				this.foreground.delete(session);
				resolve({
					exitCode: session.timedOut ? 124 : (code ?? 1),
					output: `${session.chunks.join('')}${note}`,
				});
			};
		});
	}

	/** Stops the commands someone waits for. Background commands go on. */
	stopForeground(): void {
		for (const session of this.foreground) {
			session.stopped = true;
			stopProcess(session.child, 'SIGTERM');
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
			session.stopped = true;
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
