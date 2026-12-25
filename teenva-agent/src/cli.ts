import path from 'node:path';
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
import type { AgentMode, AgentModel, TeenvaHost } from './types.ts';

export interface CliIo {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	env: Record<string, string | undefined>;
}

export interface CliDeps {
	host?: TeenvaHost;
	model?: AgentModel;
}

export async function runCli(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<number> {
	const command = argv[0];
	if (!command || command === '--help' || command === 'help') {
		io.stdout('teenva run --message <text> [--root dir] [--mode ask|plan|agent|debug] [--knowledge on|digest-only|off]\nteenva schedule --file .teenva/schedule.json [--allow a,b]\nteenva cloud --message <text> --review-url <url>\n');
		return command ? 0 : 2;
	}
	const root = readFlag(argv, '--root') ?? io.env.TEENVA_ROOT ?? process.cwd();
	const host = deps.host ?? new DiskHost(root);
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
	if (command !== 'run') {
		io.stderr(`Unknown command ${command}\n`);
		return 2;
	}
	const message = readFlag(argv, '--message');
	if (!message) {
		io.stderr('teenva run requires --message\n');
		return 2;
	}
	const model = deps.model ?? modelFromEnv(io, host.workspaceRoot);
	if (!model) {
		io.stderr('Set TEENVA_API_URL or pass a model. The CLI did not call the network.\n');
		return 2;
	}
	let streamed = false;
	const result = await runAgent({
		model,
		host,
		profile: teenvaProfile(),
		mode: mode ?? 'agent',
		userMessage: message,
		// `--knowledge on|digest-only|off` or TEENVA_KNOWLEDGE_INJECTION; same values as the editor setting `teenva.agent.knowledgeInjection`.
		knowledge: { mode: normalizeInjectionMode(readFlag(argv, '--knowledge') ?? io.env.TEENVA_KNOWLEDGE_INJECTION) },
		backoff: async () => {},
		onAssistantDelta: delta => {
			streamed = true;
			io.stdout(delta);
		},
	});
	if (streamed) {
		io.stdout('\n');
	} else if (result.finalText) {
		io.stdout(`${result.finalText}\n`);
	}
	if (result.stopReason === 'error' || result.stopReason === 'auth') {
		io.stderr(`${result.stopDetail ?? result.stopReason}\n`);
		return 1;
	}
	return 0;
}

async function runSchedule(argv: string[], io: CliIo, host: TeenvaHost, model: AgentModel | undefined): Promise<number> {
	const file = readFlag(argv, '--file') ?? '.teenva/schedule.json';
	const target = path.resolve(host.workspaceRoot, file);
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
		backoff: async () => {},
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
		backoff: async () => {},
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
		maxInputTokens: 131_072,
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

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
	// The real process uses the local knowledge service (offline pack, no account needed). Library callers and tests plug their own.
	setKnowledgeServiceFactory(getKnowledgeService);
	runCli(process.argv.slice(2), {
		stdout: text => process.stdout.write(text),
		stderr: text => process.stderr.write(text),
		env: process.env,
	}).then(code => {
		process.exit(code);
	});
}
