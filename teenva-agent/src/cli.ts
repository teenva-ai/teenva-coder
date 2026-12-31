import os from 'node:os';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createChatCompletionsModel, teenvaProfile } from './chat-completions.ts';
import { repoIdForWorkspace } from './memory-sync.ts';
import { prepareCloudRun } from './cloud.ts';
import { DiskHost } from './disk-host.ts';
import { getKnowledgeService } from './knowledge/service.ts';
import { normalizeInjectionMode } from './knowledge/protocol.ts';
import { setKnowledgeServiceFactory } from './knowledge/provider.ts';
import { runAgent } from './runtime.ts';
import { parseAllowlist, parseSchedule, scheduleBlockReason } from './schedule.ts';
import type { AgentMode, AgentModel, Message, RunOptions, TeenvaHost, ToolEvent } from './types.ts';
import { scheduleFilePath } from './workspace-state.ts';

export interface CliIo {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	env: Record<string, string | undefined>;
	/** Asks the person at the terminal. Undefined at the end of the input. Absent when nobody can answer. */
	ask?: (question: string) => Promise<string | undefined>;
}

export interface CliDeps {
	host?: TeenvaHost;
	model?: AgentModel;
}

export async function runCli(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<number> {
	const command = argv[0];
	if (!command || command === '--help' || command === 'help') {
		io.stdout('teenva run --message <text> [--root dir] [--mode ask|plan|agent|debug] [--yes] [--quiet] [--allow-dir folder] [--knowledge on|digest-only|off]\nteenva chat [--root dir] [--mode ...] [--yes] [--quiet] [--allow-dir folder]   one message per line, the conversation goes on, /exit ends it\n  --yes    run every command and delete without asking\n  --quiet  do not show the steps\n  --allow-dir folder  also read and change files in this folder outside the project, can be given more than once\nteenva schedule --file <schedule.json> [--allow a,b]\nteenva cloud --message <text> --review-url <url>\n');
		return command ? 0 : 2;
	}
	const root = readFlag(argv, '--root') ?? io.env.TEENVA_ROOT ?? process.cwd();
	const extraRoots = readFlags(argv, '--allow-dir');
	if (extraRoots.some(folder => !folder || folder.startsWith('--'))) {
		io.stderr('--allow-dir needs a folder\n');
		return 2;
	}
	const host = deps.host ?? new DiskHost(root, extraRoots.map(folder => folder!.replace(/^~(?=$|[\\/])/, os.homedir())));
	const mode = readMode(readFlag(argv, '--mode'));
	if (readFlag(argv, '--mode') && !mode) {
		io.stderr('mode must be ask, plan, agent, or debug\n');
		return 2;
	}
	if (command === 'schedule') {
		return runSchedule(argv, io, host, deps.model);
	}
	if (command === 'cloud') {
		return runCloud(argv, io, host, deps.model, mode ?? 'agent');
	}
	if (command !== 'run' && command !== 'chat') {
		io.stderr(`Unknown command ${command}\n`);
		return 2;
	}
	const message = readFlag(argv, '--message');
	if (!message && command === 'run') {
		io.stderr('teenva run requires --message\n');
		return 2;
	}
	const model = deps.model ?? modelFromEnv(io, host.workspaceRoot);
	if (!model) {
		io.stderr('Set TEENVA_API_URL or pass a model. The CLI did not call the network.\n');
		return 2;
	}
	const quiet = argv.includes('--quiet');
	const base: Omit<RunOptions, 'userMessage'> = {
		model,
		host,
		profile: teenvaProfile(),
		mode: mode ?? 'agent',
		// `--knowledge on|digest-only|off` or TEENVA_KNOWLEDGE_INJECTION; same values as the editor setting `teenva.agent.knowledgeInjection`.
		knowledge: { mode: normalizeInjectionMode(readFlag(argv, '--knowledge') ?? io.env.TEENVA_KNOWLEDGE_INJECTION) },
		// On like the editor setting `teenva.agent.replayReasoning`.
		replayReasoning: true,
		// Read, edit and terminal tools. The editor brings its own.
		harnessTools: true,
		approve: approver(io, argv.includes('--yes')),
		onTool: quiet ? undefined : event => showStep(io, event),
	};
	if (message) {
		return (await runTurn(io, base, message, undefined, quiet)).code;
	}
	let history: Message[] | undefined;
	let code = 0;
	for (;;) {
		const line = (await io.ask?.('\nyou> '))?.trim();
		if (line === undefined || line === '/exit') {
			return code;
		}
		if (line) {
			const turn = await runTurn(io, base, line, history, quiet);
			history = turn.messages;
			code = turn.code;
		}
	}
}

async function runTurn(io: CliIo, base: Omit<RunOptions, 'userMessage'>, message: string, history: Message[] | undefined, quiet: boolean): Promise<{ code: number; messages: Message[] }> {
	let streamed = '';
	const started = Date.now();
	const result = await runAgent({
		...base,
		initialMessages: history,
		userMessage: message,
		onAssistantDelta: delta => {
			streamed += delta;
			io.stdout(delta);
		},
	});
	if (streamed) {
		io.stdout('\n');
	}
	// The closing summary comes from the `finish` tool, so it is not in the stream.
	if (result.finalText && !streamed.includes(result.finalText.trim())) {
		io.stdout(`${result.finalText}\n`);
	}
	if (!quiet) {
		const steps = result.messages.slice(history?.length ?? 0).filter(item => item.role === 'assistant').length;
		io.stderr(`[${result.stopReason}, ${steps} steps, ${Math.round((Date.now() - started) / 1000)} s]\n`);
	}
	if (result.stopReason === 'error' || result.stopReason === 'auth') {
		io.stderr(`${result.stopDetail ?? result.stopReason}\n`);
		return { code: 1, messages: result.messages };
	}
	return { code: 0, messages: result.messages };
}

/** Undefined when nobody can answer: the runtime then refuses what needs approval. */
function approver(io: CliIo, yes: boolean): RunOptions['approve'] {
	if (yes) {
		return async () => true;
	}
	const ask = io.ask;
	return ask && (async action => /^y(?:es)?$/i.test((await ask(`Allow: ${action} ? [y/N] `))?.trim() ?? ''));
}

function showStep(io: CliIo, event: ToolEvent): void {
	if (event.phase !== 'end') {
		return;
	}
	const clip = (text: string, max: number) => {
		const line = text.replace(/\s+/g, ' ').trim();
		return line.length > max ? `${line.slice(0, max)}…` : line;
	};
	io.stderr(`  ${event.success ? '+' : 'x'} ${event.name} ${clip(JSON.stringify(event.input ?? {}), 160)}${event.success ? '' : `\n      ${clip(event.output ?? '', 200)}`}\n`);
}

async function runSchedule(argv: string[], io: CliIo, host: TeenvaHost, model: AgentModel | undefined): Promise<number> {
	const file = readFlag(argv, '--file') ?? scheduleFilePath(host.workspaceRoot);
	const target = path.isAbsolute(file) ? file : path.resolve(host.workspaceRoot, file);
	let raw = '';
	try {
		raw = await host.readFile(target);
	} catch {
		io.stderr(`Could not read schedule ${file}\n`);
		return 2;
	}
	const spec = parseSchedule(raw);
	if (!spec) {
		io.stderr('Schedule file needs name, prompt, and mcpServers.\n');
		return 2;
	}
	const allowlist = parseAllowlist(readFlag(argv, '--allow') ?? io.env.TEENVA_MCP_ALLOW);
	const blocked = scheduleBlockReason(spec.mcpServers, allowlist);
	if (blocked) {
		io.stderr(`${blocked}\n`);
		return 1;
	}
	const runner = model ?? modelFromEnv(io, host.workspaceRoot);
	if (!runner) {
		io.stderr('Set TEENVA_API_URL or pass a model. The CLI did not call the network.\n');
		return 2;
	}
	const result = await runAgent({
		model: runner,
		host,
		profile: teenvaProfile(),
		mode: 'agent',
		userMessage: spec.prompt,
	});
	io.stdout(`Schedule ${spec.name} allowed.\n`);
	if (result.finalText) {
		io.stdout(`${result.finalText}\n`);
	}
	return 0;
}

async function runCloud(argv: string[], io: CliIo, host: TeenvaHost, model: AgentModel | undefined, mode: AgentMode): Promise<number> {
	const prepared = prepareCloudRun({ reviewUrl: readFlag(argv, '--review-url'), env: io.env });
	if (!prepared.ok) {
		io.stderr(`${prepared.reason}\n`);
		return 1;
	}
	const message = readFlag(argv, '--message');
	if (!message) {
		io.stderr('teenva cloud requires --message\n');
		return 2;
	}
	const runner = model ?? modelFromEnv(io, host.workspaceRoot);
	if (!runner) {
		io.stderr('Set TEENVA_API_URL or pass a model. The CLI did not call the network.\n');
		return 2;
	}
	const keys = Object.keys(prepared.run.env).sort().join(',');
	io.stdout(`Review: ${prepared.run.reviewUrl}\nWorker env keys: ${keys}\n`);
	const result = await runAgent({
		model: runner,
		host,
		profile: teenvaProfile(),
		mode,
		userMessage: message,
	});
	if (result.finalText) {
		io.stdout(`${result.finalText}\n`);
	}
	return 0;
}

function modelFromEnv(io: CliIo, root: string): AgentModel | undefined {
	const url = io.env.TEENVA_API_URL;
	if (!url) {
		return undefined;
	}
	return createChatCompletionsModel({
		url,
		modelId: io.env.TEENVA_MODEL ?? 'teenva-ai',
		apiKey: io.env.TEENVA_API_KEY,
		vision: true,
		maxInputTokens: 49_000,
		maxOutputTokens: 16_000,
		repoId: repoIdForWorkspace(root),
	});
}

function readMode(value: string | undefined): AgentMode | undefined {
	if (value === 'ask' || value === 'plan' || value === 'agent' || value === 'debug') {
		return value;
	}
	return undefined;
}

function readFlag(argv: string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	if (index === -1) {
		return undefined;
	}
	return argv[index + 1];
}

/** Every value of a flag that can be given more than once. */
function readFlags(argv: string[], name: string): Array<string | undefined> {
	return argv.flatMap((arg, index) => arg === name ? [argv[index + 1]] : []);
}

const waiting: string[] = [];
const askers: Array<(line: string | undefined) => void> = [];
const listening = new WeakSet<Interface>();
let inputEnded = false;

/** One line from the terminal, or from a file piped in. Lines that arrive early wait for the next question. */
function askLine(question: string, lines: Interface): Promise<string | undefined> {
	if (!listening.has(lines)) {
		listening.add(lines);
		lines.on('line', line => {
			const next = askers.shift();
			if (next) {
				next(line);
			} else {
				waiting.push(line);
			}
		});
		lines.on('close', () => {
			inputEnded = true;
			askers.splice(0).forEach(next => next(undefined));
		});
	}
	process.stderr.write(question);
	if (waiting.length > 0) {
		return Promise.resolve(waiting.shift());
	}
	return inputEnded ? Promise.resolve(undefined) : new Promise(resolve => askers.push(resolve));
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
	// The real process uses the local knowledge service (offline pack, no account needed). Library callers and tests plug their own.
	setKnowledgeServiceFactory(getKnowledgeService);
	let lines: Interface | undefined;
	runCli(process.argv.slice(2), {
		ask: process.stdin.isTTY || process.argv[2] === 'chat' ? question => askLine(question, lines ??= createInterface({ input: process.stdin })) : undefined,
		stdout: text => process.stdout.write(text),
		stderr: text => process.stderr.write(text),
		env: process.env,
	}).then(code => {
		process.exit(code);
	});
}
