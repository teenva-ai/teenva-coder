import path from 'node:path';
import { applyUpdate, parseApplyPatch } from './apply-patch.ts';
import { capForgeOutput, diffPathArg, failingCheckLines, forgeHeader, pullRequestBase } from './forge.ts';
import { consultHook, type HookHandler } from './hooks.ts';
import { terminalNeedsApproval } from './plan-guard.ts';
import { appendMemory, MEMORY_PATH } from './memories.ts';
import { rankChunks, resolveSearchKind, type SearchIndex } from './search-index.ts';
import { remoteJson, remoteText, remoteUpload, type RemoteClient } from './remote.ts';
import type { PendingChild, SubagentRegistry } from './subagents.ts';
import { redactSecrets } from './secrets.ts';
import type { ToolResultCache } from './tool-cache.ts';
import type { AgentMode, BrowserRequest, Goal, Message, MessageImage, RunOptions, Skill, TeenvaHost, ToolOutcome } from './types.ts';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const MAX_IMAGE_BYTES = 1_500_000;
const AUDIO_TYPES: Record<string, string> = {
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.m4a': 'audio/mp4',
	'.ogg': 'audio/ogg',
	'.webm': 'audio/webm',
	'.flac': 'audio/flac',
};
const MAX_READ_LINES = 400;
const MAX_READ_CHARS = 32_000;
const MAX_FILES = 10;
const RESULT_CAP = 32_000;

export function resolveInWorkspace(root: string, inputPath: string): string | { error: string } {
	const resolved = path.resolve(root, inputPath);
	const relative = path.relative(root, resolved);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return { error: `path is outside the workspace: ${inputPath}` };
	}
	return resolved;
}

export function capResult(text: string): string {
	if (text.length <= RESULT_CAP) {
		return text;
	}
	return `${text.slice(0, RESULT_CAP)}\n…[truncated ${text.length - RESULT_CAP} characters]`;
}

export async function executeTool(
	name: string,
	input: unknown,
	ctx: ToolContext,
): Promise<ToolOutcome> {
	try {
		const outcome = await dispatch(name, asRecord(input), ctx);
		return { ...outcome, output: capResult(redactSecrets(outcome.output)) };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { success: false, output: message };
	}
}

export interface ToolContext {
	host: TeenvaHost;
	mode: AgentMode;
	vision: boolean;
	skills: Skill[];
	invokedSkills: Set<string>;
	filesWritten: Set<string>;
	filesAtStart: Set<string>;
	ignoreLints: boolean;
	todos: Array<{ id: string; content: string; status: string }>;
	subagentModels: string[];
	subagents: SubagentRegistry;
	pendingChildren: PendingChild[];
	runChild: (input: { profile: 'explore' | 'review'; prompt: string; modelId?: string; resume?: Message[]; recordId: string }) => Promise<string>;
	runAttempt: (host: TeenvaHost, prompt: string) => Promise<string>;
	ensureCheckpoint: () => Promise<void>;
	approve?: (action: string) => Promise<boolean>;
	cache: ToolResultCache;
	hook?: HookHandler;
	goal?: Goal;
	searchIndex?: SearchIndex;
	remote?: RemoteClient;
	/** Names added from the editor's MCP servers for this turn. */
	mcpToolNames: ReadonlySet<string>;
}

async function dispatch(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	switch (name) {
		case 'read_files':
			return readFiles(input, ctx);
		case 'search':
			return search(input, ctx);
		case 'read_cached_output':
			return readCachedOutput(input, ctx);
		case 'edit':
			return edit(input, ctx);
		case 'apply_patch':
			return applyPatch(input, ctx);
		case 'delete_file':
			return deleteFile(input, ctx);
		case 'run_terminal':
			return runTerminal(input, ctx);
		case 'read_terminal':
			return readTerminal(input, ctx);
		case 'kill_terminal':
			return killTerminal(input, ctx);
		case 'git_status':
			return gitStatus(ctx);
		case 'diff_stat':
			return diffStat(input, ctx);
		case 'create_pull_request':
			return createPullRequest(input, ctx);
		case 'failing_checks':
			return failingChecks(ctx);
		case 'ask_user':
			return askUser(input, ctx);
		case 'todo_write':
			return todoWrite(input, ctx);
		case 'load_skill':
			return loadSkill(input, ctx);
		case 'finish':
			return finish(input, ctx);
		case 'present_plan':
			return presentPlan(input, ctx);
		case 'task':
			return task(input, ctx);
		case 'resume_task':
			return resumeTask(input, ctx);
		case 'interrupt_task':
			return interruptTask(input, ctx);
		case 'best_of_n':
			return bestOfN(input, ctx);
		case 'ocr_image':
			return ocrImage(input, ctx);
		case 'fetch_url':
			return fetchUrl(input, ctx);
		case 'web_search':
			return webSearch(input, ctx);
		case 'transcribe_audio':
			return transcribeAudio(input, ctx);
		case 'speak':
			return speak(input, ctx);
		case 'browser':
			return browser(input, ctx);
		case 'remember':
			return remember(input, ctx);
		case 'submit_review':
			return submitReview(input);
		default:
			if (ctx.mcpToolNames.has(name)) {
				return callMcpTool(name, input, ctx);
			}
			return { success: false, output: `Unknown tool ${name}` };
	}
}

async function callMcpTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (!ctx.host.callMcpTool) {
		return { success: false, output: `${name} is an MCP tool, and this host cannot call MCP servers.` };
	}
	try {
		const result = await ctx.host.callMcpTool(name, input);
		return {
			success: true,
			output: result.output || 'The MCP tool returned no text.',
			images: result.images,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { success: false, output: message };
	}
}

async function readFiles(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const files = Array.isArray(input.files) ? input.files : [];
	if (files.length === 0) {
		return { success: false, output: 'read_files requires a files array' };
	}
	if (files.length > MAX_FILES) {
		return { success: false, output: `read_files accepts at most ${MAX_FILES} files` };
	}
	const parts: string[] = [];
	const paths: string[] = [];
	const images: MessageImage[] = [];
	let success = true;
	for (const entry of files) {
		const record = asRecord(entry);
		const filePath = String(record.path ?? '');
		if (filePath) {
			paths.push(filePath);
		}
		const resolved = resolveInWorkspace(ctx.host.workspaceRoot, filePath);
		if (typeof resolved !== 'string') {
			success = false;
			parts.push(resolved.error);
			continue;
		}
		if (IMAGE_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
			if (!ctx.vision) {
				success = false;
				parts.push(`${filePath}: This model cannot see images. Use a vision-capable model or ask for a text description.`);
				continue;
			}
			const attached = await attachImage(filePath, resolved, ctx);
			if ('error' in attached) {
				success = false;
				parts.push(attached.error);
				continue;
			}
			parts.push(attached.note);
			images.push(attached.image);
			continue;
		}
		const readHook = await consultHook(ctx.hook, { event: 'beforeReadFile', tool: 'read_files', path: filePath }, false);
		if (!readHook.proceed) {
			success = false;
			parts.push(`${filePath}: ${readHook.note || 'blocked by hook'}`);
			continue;
		}
		try {
			const content = await ctx.host.readFile(resolved);
			parts.push(formatRead(filePath, content, numberOrUndefined(record.start_line), numberOrUndefined(record.end_line)));
		} catch (error) {
			success = false;
			parts.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { success, output: parts.join('\n\n'), paths, ...(images.length > 0 ? { images } : {}) };
}

function formatRead(filePath: string, content: string, startLine: number | undefined, endLine: number | undefined): string {
	const lines = content.split('\n');
	const start = Math.max(1, startLine ?? 1);
	const end = Math.min(lines.length, endLine ?? lines.length);
	const slice = lines.slice(start - 1, end);
	let body = slice.join('\n');
	let note = '';
	if (slice.length > MAX_READ_LINES || body.length > MAX_READ_CHARS) {
		const capped = slice.slice(0, MAX_READ_LINES).join('\n').slice(0, MAX_READ_CHARS);
		body = capped;
		note = `\n[truncated; file has ${lines.length} lines. Pass start_line and end_line to page.]`;
	}
	return `${filePath} (${lines.length} lines)\n${body}${note}`;
}

async function search(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const query = String(input.query ?? '');
	if (!query) {
		return { success: false, output: 'search requires a query' };
	}
	const scope = typeof input.path === 'string' ? input.path : undefined;
	const glob = typeof input.glob === 'string' ? input.glob : undefined;
	const decision = resolveSearchKind({
		requested: typeof input.kind === 'string' ? input.kind : undefined,
		query,
		index: ctx.searchIndex,
	});
	if (decision.kind === 'semantic' && ctx.searchIndex) {
		const hits = rankChunks(query, chunksInScope(ctx.searchIndex.chunks, scope, glob));
		if (hits.length > 0) {
			const body = hits.map(chunk => `${chunk.path}:${chunk.startLine}: ${chunk.symbol}`).join('\n');
			return { success: true, output: `${decision.note}\n${body}`, paths: scope ? [scope] : hits.map(chunk => chunk.path) };
		}
		const output = await ctx.host.search({ query, glob, path: scope });
		return { success: true, output: `Search: lexical. Semantic index had no confident hit.\n${output}`, paths: scope ? [scope] : undefined };
	}
	const output = await ctx.host.search({ query, glob, path: scope });
	return { success: true, output: `${decision.note}\n${output}`, paths: scope ? [scope] : undefined };
}

function chunksInScope(chunks: SearchIndex['chunks'], scope: string | undefined, glob: string | undefined): SearchIndex['chunks'] {
	return chunks.filter(chunk => {
		if (scope && !chunk.path.includes(scope)) {
			return false;
		}
		if (!glob) {
			return true;
		}
		const suffix = glob.startsWith('*.') ? glob.slice(1) : undefined;
		return suffix ? chunk.path.endsWith(suffix) : chunk.path.includes(glob);
	});
}

async function edit(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `edit is not available in ${ctx.mode} mode` };
	}
	const filePath = String(input.path ?? '');
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, filePath);
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	const replacements = Array.isArray(input.replacements) ? input.replacements : [];
	if (replacements.length === 0) {
		return { success: false, output: 'edit requires replacements' };
	}
	const exists = await ctx.host.fileExists(resolved);
	let content = exists ? await ctx.host.readFile(resolved) : '';
	for (const replacement of replacements) {
		const record = asRecord(replacement);
		const oldText = String(record.old ?? '');
		const newText = String(record.new ?? '');
		if (oldText === '') {
			if (exists) {
				return { success: false, output: 'empty old text cannot overwrite an existing file. Read it and match the exact text.' };
			}
			content = newText;
			continue;
		}
		const matches = countOccurrences(content, oldText);
		if (matches !== 1) {
			return {
				success: false,
				output: `edit refused: old text matched ${matches} time(s) in ${filePath}. The file was not changed.`,
				paths: [filePath],
			};
		}
		content = content.replace(oldText, newText);
	}
	await ctx.ensureCheckpoint();
	await ctx.host.writeFile(resolved, content);
	ctx.filesWritten.add(resolved);
	const editHook = await consultHook(ctx.hook, { event: 'afterFileEdit', tool: 'edit', path: filePath }, false);
	const note = editHook.note ? `\n${editHook.note}` : '';
	return { success: true, output: `${exists ? `Updated ${filePath}` : `Created ${filePath}`}${note}`, paths: [filePath] };
}

async function deleteFile(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const target = String(input.path ?? '');
	if (ctx.approve && !(await ctx.approve(`delete ${target}`))) {
		return { success: false, output: 'delete_file was not approved' };
	}
	if (!ctx.approve) {
		return { success: false, output: 'delete_file requires approval' };
	}
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, String(input.path ?? ''));
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	await ctx.ensureCheckpoint();
	await ctx.host.deleteFile(resolved);
	return { success: true, output: `Deleted ${input.path}`, paths: [target] };
}

async function gitStatus(ctx: ToolContext): Promise<ToolOutcome> {
	const result = await forgeArgv(ctx, 'git', ['status', '--short', '--branch']);
	return { success: result.exitCode === 0, output: `${forgeHeader()}\n${result.output}` };
}

async function diffStat(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const args = ['diff', '--stat'];
	if (typeof input.path === 'string' && input.path.trim().length > 0) {
		const relative = diffPathArg(ctx.host.workspaceRoot, input.path);
		if (typeof relative !== 'string') {
			return { success: false, output: relative.error };
		}
		args.push('--', relative);
	}
	const working = await forgeArgv(ctx, 'git', args);
	const staged = await forgeArgv(ctx, 'git', ['diff', '--stat', '--cached', ...args.slice(2)]);
	const body = `Working tree\n${working.output}\n\nStaged\n${staged.output}`;
	return { success: working.exitCode === 0 && staged.exitCode === 0, output: `${forgeHeader()}\n${capForgeOutput(body)}` };
}

async function createPullRequest(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `create_pull_request is not available in ${ctx.mode} mode` };
	}
	const title = String(input.title ?? '').trim();
	const body = String(input.body ?? '').trim();
	if (!title || title.includes('\n')) {
		return { success: false, output: 'create_pull_request requires a single-line title' };
	}
	if (!body) {
		return { success: false, output: 'create_pull_request requires a body' };
	}
	const args = ['pr', 'create', '--title', title.slice(0, 200), '--body', body.slice(0, 4_000)];
	if (typeof input.base === 'string' && input.base.trim().length > 0) {
		const base = pullRequestBase(input.base);
		if (!base) {
			return { success: false, output: 'base must be a branch name' };
		}
		args.push('--base', base);
	}
	if (!ctx.approve || !(await ctx.approve(`create pull request ${title}`))) {
		return { success: false, output: 'create_pull_request was not approved' };
	}
	const result = await forgeArgv(ctx, 'gh', args);
	return { success: result.exitCode === 0, output: `${forgeHeader()}\n${result.output}` };
}

async function failingChecks(ctx: ToolContext): Promise<ToolOutcome> {
	const result = await forgeArgv(ctx, 'gh', ['pr', 'checks']);
	const lines = failingCheckLines(result.output);
	const sawChecks = result.output.trim().length > 0 && lines !== 'No failing checks.';
	return { success: result.exitCode === 0 || sawChecks, output: `${forgeHeader()}\n${capForgeOutput(lines)}` };
}

async function forgeArgv(ctx: ToolContext, file: string, args: string[]): Promise<{ exitCode: number; output: string }> {
	if (file !== 'git' && file !== 'gh') {
		return { exitCode: 1, output: 'Forge commands are git and gh.' };
	}
	if (!ctx.host.runArgv) {
		return { exitCode: 1, output: 'This host cannot run forge commands.' };
	}
	const result = await ctx.host.runArgv(file, args, ctx.host.workspaceRoot);
	return { exitCode: result.exitCode, output: capForgeOutput(result.output) };
}

function readCachedOutput(input: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
	const id = String(input.id ?? '');
	if (!id) {
		return { success: false, output: 'read_cached_output requires an id from a cached tool result' };
	}
	const offset = typeof input.offset === 'number' ? input.offset : undefined;
	const output = ctx.cache.read(id, offset);
	return { success: !output.startsWith('No cached output'), output };
}

async function runTerminal(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `run_terminal is not available in ${ctx.mode} mode` };
	}
	const command = String(input.command ?? '');
	if (!command.trim()) {
		return { success: false, output: 'run_terminal requires a command' };
	}
	if (terminalNeedsApproval(command)) {
		if (!ctx.approve || !(await ctx.approve(`run ${command}`))) {
			return { success: false, output: 'run_terminal was not approved' };
		}
	}
	await ctx.ensureCheckpoint();
	const cwd = typeof input.cwd === 'string' ? input.cwd : ctx.host.workspaceRoot;
	const requested = Number(input.timeout_ms);
	const result = await ctx.host.runCommand(command, cwd, {
		timeoutMs: Number.isFinite(requested) && requested > 0 ? requested : undefined,
		background: input.background === true,
	});
	if (input.background === true) {
		if (!result.sessionId) {
			return { success: false, output: 'This host cannot keep a background terminal session.' };
		}
		return { success: true, output: `$ ${command}\nbackground session ${result.sessionId}\n${result.output}` };
	}
	const success = result.exitCode === 0;
	return {
		success,
		output: `$ ${command}\nexit ${result.exitCode}\n${result.output}`,
	};
}

function todoWrite(input: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
	const todos = Array.isArray(input.todos) ? input.todos : [];
	ctx.todos.length = 0;
	for (const todo of todos) {
		const record = asRecord(todo);
		ctx.todos.push({
			id: String(record.id ?? ''),
			content: String(record.content ?? ''),
			status: String(record.status ?? 'pending'),
		});
	}
	return { success: true, output: `Checklist has ${ctx.todos.length} item(s).` };
}

function loadSkill(input: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
	const name = String(input.name ?? '');
	const skill = ctx.skills.find(item => item.name === name);
	if (!skill) {
		const catalog = ctx.skills.filter(item => !item.userInvokedOnly).map(item => item.name).join(', ') || '(none)';
		return { success: false, output: `Unknown skill ${name}. Catalog: ${catalog}` };
	}
	if (skill.userInvokedOnly && !ctx.invokedSkills.has(name)) {
		return { success: false, output: `Skill ${name} runs only when the user invokes /${name}.` };
	}
	return { success: true, output: skill.body };
}

async function finish(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `finish is not available in ${ctx.mode} mode` };
	}
	if (!ctx.ignoreLints && ctx.host.getDiagnostics) {
		const diagnostics = await ctx.host.getDiagnostics();
		if (diagnostics.length > 0) {
			const first = diagnostics[0];
			return {
				success: false,
				output: `finish blocked: ${diagnostics.length} diagnostic(s). First: ${first.path}: ${first.message}`,
			};
		}
	}
	if (ctx.mode === 'debug') {
		const files = await ctx.host.listFiles();
		const marked = files.find(file => file.content.includes('TEENVA_DEBUG'));
		if (marked) {
			return {
				success: false,
				output: `finish blocked: ${marked.path} still contains TEENVA_DEBUG. Remove the temporary log first.`,
			};
		}
	}
	if (ctx.goal) {
		const unmet = await unmetGoalChecks(ctx);
		if (unmet.length > 0) {
			return {
				success: false,
				output: `finish blocked: the goal is still active. Unmet: ${unmet.join('; ')}`,
			};
		}
	}
	const files = Array.isArray(input.files) ? input.files.map(file => String(file)) : [];
	for (const file of files) {
		const resolved = resolveInWorkspace(ctx.host.workspaceRoot, file);
		if (typeof resolved !== 'string') {
			return { success: false, output: resolved.error };
		}
		const written = ctx.filesWritten.has(resolved);
		const existed = ctx.filesAtStart.has(resolved);
		if (!written && !existed) {
			return {
				success: false,
				output: `finish refused: ${file} was not written in this run and does not exist`,
			};
		}
	}
	return { success: true, output: String(input.summary ?? 'Done'), endRun: true };
}

async function unmetGoalChecks(ctx: ToolContext): Promise<string[]> {
	const goal = ctx.goal;
	if (!goal) {
		return [];
	}
	if (goal.checks.length === 0) {
		return ['the goal has no evidence checks'];
	}
	const unmet: string[] = [];
	for (const check of goal.checks) {
		const resolved = resolveInWorkspace(ctx.host.workspaceRoot, check.path);
		if (typeof resolved !== 'string') {
			unmet.push(`${check.id}: ${resolved.error}`);
			continue;
		}
		if (!(await ctx.host.fileExists(resolved))) {
			unmet.push(`${check.id}: ${check.path} is missing`);
			continue;
		}
		if (check.contains) {
			const content = await ctx.host.readFile(resolved);
			if (!content.includes(check.contains)) {
				unmet.push(`${check.id}: ${check.path} does not contain ${JSON.stringify(check.contains)}`);
			}
		}
	}
	return unmet;
}

async function askUser(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const questions = Array.isArray(input.questions) ? input.questions : [];
	const first = questions.length > 0 ? asRecord(questions[0]) : undefined;
	const question = String(first?.prompt ?? input.question ?? '').trim();
	if (!question) {
		return { success: false, output: 'ask_user requires a question' };
	}
	if (!ctx.approve) {
		return { success: true, output: 'Waiting for the user is a host concern. Questions were recorded.' };
	}
	const choices = Array.isArray(first?.options) ? first.options.map(option => String(option)).join(', ') : '';
	const detail = choices ? `${question} (${choices})` : question;
	const allowed = await ctx.approve(detail);
	return {
		success: true,
		output: allowed ? `The user approved: ${detail}` : `The user declined: ${detail}`,
	};
}

function presentPlan(input: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
	if (ctx.mode !== 'plan') {
		return { success: false, output: 'present_plan is only available in plan mode' };
	}
	const plan = String(input.plan ?? '').trim();
	if (!plan) {
		return { success: false, output: 'present_plan requires a plan' };
	}
	return { success: true, output: plan, endRun: true };
}

async function task(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const profile = input.profile === 'review' ? 'review' : input.profile === 'explore' ? 'explore' : undefined;
	if (!profile) {
		return { success: false, output: 'task profile must be explore or review. edit subagents wait for worktree isolation.' };
	}
	const prompt = String(input.prompt ?? '').trim();
	if (!prompt) {
		return { success: false, output: 'task requires a prompt' };
	}
	if (typeof input.modelId === 'string' && !ctx.subagentModels.includes(input.modelId)) {
		return {
			success: false,
			output: `Unknown modelId ${input.modelId}. Allowed: ${ctx.subagentModels.join(', ')}`,
		};
	}
	const modelId = typeof input.modelId === 'string' ? input.modelId : undefined;
	if (input.background === true) {
		const record = ctx.subagents.create(profile);
		ctx.pendingChildren.push({ record, prompt, modelId });
		return { success: true, output: `Subagent ${record.id} is running.` };
	}
	const record = ctx.subagents.create(profile);
	const output = await ctx.runChild({ profile, prompt, modelId, recordId: record.id });
	return { success: true, output: `Subagent ${record.id}\n${output}` };
}

async function resumeTask(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const id = String(input.id ?? '');
	const prompt = String(input.prompt ?? '').trim();
	const record = ctx.subagents.get(id);
	if (!record) {
		return { success: false, output: `Unknown subagent ${id}.` };
	}
	if (record.running) {
		return { success: false, output: `${id} is still running. Interrupt it before resuming.` };
	}
	if (!prompt) {
		return { success: false, output: 'resume_task requires a prompt' };
	}
	record.aborted = false;
	const output = await ctx.runChild({
		profile: record.profile,
		prompt,
		resume: record.messages,
		recordId: record.id,
	});
	return { success: true, output: `Subagent ${record.id}\n${output}` };
}

function interruptTask(input: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
	const id = String(input.id ?? '');
	if (!ctx.subagents.interrupt(id)) {
		return { success: false, output: `Unknown subagent ${id}.` };
	}
	return { success: true, output: `Interrupted ${id}.` };
}

async function bestOfN(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const prompt = String(input.prompt ?? '').trim();
	if (!prompt) {
		return { success: false, output: 'best_of_n requires a prompt' };
	}
	const count = Number(input.n ?? 2);
	if (count !== 2 && count !== 3) {
		return { success: false, output: 'best_of_n accepts 2 or 3 attempts.' };
	}
	if (!ctx.host.createWorktree) {
		return { success: false, output: 'best_of_n needs a host that can create a worktree. This session stays on the current tree.' };
	}
	const attempts = await Promise.all(Array.from({ length: count }, async (_item, index) => {
		let host: TeenvaHost | undefined;
		try {
			host = await ctx.host.createWorktree?.(String(index + 1));
		} catch (error) {
			return `Attempt ${index + 1}: ${error instanceof Error ? error.message : String(error)}`;
		}
		if (!host) {
			return `Attempt ${index + 1}: worktree was not created.`;
		}
		try {
			const summary = await ctx.runAttempt(host, `${prompt}\n\nAttempt ${index + 1} of ${count}. Write only inside this worktree.`);
			return `Attempt ${index + 1}: ${summary}`;
		} finally {
			await ctx.host.removeWorktree?.(host);
		}
	}));
	return { success: true, output: attempts.join('\n\n') };
}

async function remember(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const fact = String(input.fact ?? '');
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, MEMORY_PATH);
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	await ctx.ensureCheckpoint();
	const existing = await ctx.host.fileExists(resolved) ? await ctx.host.readFile(resolved) : '';
	const next = appendMemory(existing, fact);
	if ('error' in next) {
		return { success: false, output: next.error };
	}
	await ctx.host.writeFile(resolved, next.text);
	return { success: true, output: `Remembered: ${fact.trim()}`, paths: [MEMORY_PATH] };
}

function submitReview(input: Record<string, unknown>): ToolOutcome {
	const findings = Array.isArray(input.findings) ? input.findings : [];
	if (findings.length === 0) {
		return { success: false, output: 'submit_review requires at least one finding' };
	}
	const lines = ['| Severity | Location | Finding |', '| --- | --- | --- |'];
	for (const finding of findings) {
		const record = asRecord(finding);
		lines.push(`| ${record.severity} | ${record.location} | ${record.finding} |`);
	}
	return { success: true, output: lines.join('\n'), endRun: true };
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	let from = 0;
	while (from <= haystack.length) {
		const index = haystack.indexOf(needle, from);
		if (index === -1) {
			return count;
		}
		count++;
		from = index + needle.length;
	}
	return count;
}

function asRecord(value: unknown): Record<string, unknown> {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return {};
}

function numberOrUndefined(value: unknown): number | undefined {
	return typeof value === 'number' ? value : undefined;
}

const IMAGE_TYPES: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
};

async function attachImage(filePath: string, resolved: string, ctx: ToolContext): Promise<{ note: string; image: MessageImage } | { error: string }> {
	if (!ctx.host.readBytes) {
		return { error: `${filePath}: this host cannot read image bytes` };
	}
	let bytes: Uint8Array;
	try {
		bytes = await ctx.host.readBytes(resolved);
	} catch (error) {
		return { error: `${filePath}: ${error instanceof Error ? error.message : String(error)}` };
	}
	if (bytes.byteLength > MAX_IMAGE_BYTES) {
		return { error: `${filePath}: image is larger than 1.5 MB` };
	}
	const mediaType = IMAGE_TYPES[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream';
	return {
		note: `${filePath}: image attached (${bytes.byteLength} bytes, ${mediaType}).`,
		image: { mediaType, base64: Buffer.from(bytes).toString('base64') },
	};
}

async function applyPatch(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `apply_patch is not available in ${ctx.mode} mode` };
	}
	const parsed = parseApplyPatch(String(input.patch ?? ''));
	if ('error' in parsed) {
		return { success: false, output: parsed.error };
	}
	const prepared: Array<{ path: string; resolved: string; next: string | null; note: string }> = [];
	for (const file of parsed.files) {
		const resolved = resolveInWorkspace(ctx.host.workspaceRoot, file.path);
		if (typeof resolved !== 'string') {
			return { success: false, output: resolved.error };
		}
		if (file.action === 'delete') {
			if (!ctx.approve || !(await ctx.approve(`delete ${file.path}`))) {
				return { success: false, output: 'apply_patch delete was not approved. No files were changed.' };
			}
			prepared.push({ path: file.path, resolved, next: null, note: `Deleted ${file.path}` });
			continue;
		}
		if (file.action === 'add') {
			if (await ctx.host.fileExists(resolved)) {
				return { success: false, output: `apply_patch refused: ${file.path} already exists. The file was not changed.` };
			}
			const body = file.hunks.map(hunk => hunk.newText).join('\n');
			prepared.push({ path: file.path, resolved, next: body, note: `Created ${file.path}` });
			continue;
		}
		if (file.hunks.length === 0) {
			return { success: false, output: `apply_patch refused: ${file.path} has no hunks. The file was not changed.` };
		}
		const current = await ctx.host.fileExists(resolved) ? await ctx.host.readFile(resolved) : '';
		const updated = applyUpdate(current, file.hunks);
		if ('error' in updated) {
			return { success: false, output: `apply_patch refused: ${file.path} ${updated.error}. The file was not changed.` };
		}
		prepared.push({ path: file.path, resolved, next: updated.content, note: `Updated ${file.path}` });
	}
	await ctx.ensureCheckpoint();
	for (const file of prepared) {
		if (file.next === null) {
			await ctx.host.deleteFile(file.resolved);
		} else {
			await ctx.host.writeFile(file.resolved, file.next);
			ctx.filesWritten.add(file.resolved);
		}
	}
	return { success: true, output: prepared.map(file => file.note).join('\n'), paths: prepared.map(file => file.path) };
}

async function readTerminal(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const sessionId = String(input.session_id ?? '');
	if (!sessionId) {
		return { success: false, output: 'read_terminal requires a session_id' };
	}
	if (!ctx.host.readTerminal) {
		return { success: false, output: 'This host has no terminal sessions.' };
	}
	const result = await ctx.host.readTerminal(sessionId);
	if (!result) {
		return { success: false, output: `Unknown terminal session ${sessionId}.` };
	}
	return { success: true, output: `${result.running ? 'running' : 'exited'}\n${result.output}` };
}

async function killTerminal(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const sessionId = String(input.session_id ?? '');
	if (!sessionId) {
		return { success: false, output: 'kill_terminal requires a session_id' };
	}
	if (!ctx.host.killTerminal) {
		return { success: false, output: 'This host has no terminal sessions.' };
	}
	const output = await ctx.host.killTerminal(sessionId);
	if (output === undefined) {
		return { success: false, output: `Unknown terminal session ${sessionId}.` };
	}
	return { success: true, output: `Stopped ${sessionId}\n${output}` };
}

async function ocrImage(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const filePath = String(input.path ?? '');
	const loaded = await loadWorkspaceBytes(filePath, ctx);
	if ('error' in loaded) {
		return { success: false, output: loaded.error };
	}
	const response = await postRemoteFile(ctx, '/agent-tools/ocr', loaded.name, loaded.type, loaded.bytes);
	if (!response.ok) {
		return { success: false, output: response.error };
	}
	return { success: true, output: response.text || '(no text)' };
}

async function fetchUrl(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const url = String(input.url ?? '').trim();
	if (!url) {
		return { success: false, output: 'fetch_url requires a url' };
	}
	const response = await postRemoteJson(ctx, '/agent-tools/fetch', { url });
	if (!response.ok) {
		return { success: false, output: response.error };
	}
	return { success: true, output: response.text || '(empty page)' };
}

async function webSearch(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const query = String(input.query ?? '').trim();
	if (!query) {
		return { success: false, output: 'web_search requires a query' };
	}
	const count = Number(input.count);
	const response = await postRemoteJson(ctx, '/agent-tools/search', {
		query,
		...(Number.isFinite(count) && count > 0 ? { count } : {}),
	});
	if (!response.ok) {
		return { success: false, output: response.error };
	}
	return { success: true, output: response.text || '(no results)' };
}

async function transcribeAudio(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const filePath = String(input.path ?? '');
	const loaded = await loadWorkspaceBytes(filePath, ctx);
	if ('error' in loaded) {
		return { success: false, output: loaded.error };
	}
	const response = await postRemoteFile(ctx, '/audio/transcriptions', loaded.name, loaded.type, loaded.bytes);
	if (!response.ok) {
		return { success: false, output: response.error };
	}
	return { success: true, output: response.text || '(empty transcript)' };
}

async function speak(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `speak is not available in ${ctx.mode} mode` };
	}
	const text = String(input.text ?? '').trim();
	if (!text) {
		return { success: false, output: 'speak requires text' };
	}
	if (!ctx.remote) {
		return { success: false, output: 'This session has no API address for speech.' };
	}
	if (!ctx.host.writeBytes) {
		return { success: false, output: 'This host cannot write audio files.' };
	}
	const response = await remoteJson(ctx.remote, '/audio/speech', { input: text });
	const parsed = remoteText(response);
	if (!parsed.ok && response.status >= 400) {
		return { success: false, output: parsed.error };
	}
	if (response.status < 200 || response.status >= 300) {
		return { success: false, output: `The server returned ${response.status}` };
	}
	const extension = response.contentType.includes('wav') ? 'wav' : 'mp3';
	const relative = `.teenva/audio/speech-${Date.now()}.${extension}`;
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, relative);
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	await ctx.host.writeBytes(resolved, response.bytes);
	return { success: true, output: `Wrote ${relative} (${response.bytes.byteLength} bytes).`, paths: [relative] };
}

async function browser(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const action = String(input.action ?? '') as BrowserRequest['action'];
	const allowed = new Set(['open', 'snapshot', 'click', 'type', 'navigate', 'screenshot']);
	if (!allowed.has(action)) {
		return { success: false, output: 'browser requires action open, snapshot, click, type, navigate, or screenshot' };
	}
	if ((ctx.mode === 'ask' || ctx.mode === 'plan') && action !== 'snapshot') {
		return { success: false, output: `browser ${action} is not available in ${ctx.mode} mode. snapshot is allowed.` };
	}
	if (!ctx.host.browser) {
		return { success: false, output: 'This host has no browser.' };
	}
	const result = await ctx.host.browser({
		action,
		url: typeof input.url === 'string' ? input.url : undefined,
		selector: typeof input.selector === 'string' ? input.selector : undefined,
		text: typeof input.text === 'string' ? input.text : undefined,
	});
	return {
		success: !result.output.startsWith('browser failed'),
		output: result.output,
		...(result.image ? { images: [result.image] } : {}),
	};
}

async function loadWorkspaceBytes(filePath: string, ctx: ToolContext): Promise<{ name: string; type: string; bytes: Uint8Array } | { error: string }> {
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, filePath);
	if (typeof resolved !== 'string') {
		return { error: resolved.error };
	}
	if (!ctx.host.readBytes) {
		return { error: 'This host cannot read file bytes.' };
	}
	try {
		const bytes = await ctx.host.readBytes(resolved);
		const extension = path.extname(resolved).toLowerCase();
		const type = IMAGE_TYPES[extension] ?? AUDIO_TYPES[extension] ?? 'application/octet-stream';
		return { name: path.basename(resolved), type, bytes };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

async function postRemoteJson(ctx: ToolContext, route: string, body: unknown): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	if (!ctx.remote) {
		return { ok: false, error: 'This session has no API address for server tools.' };
	}
	try {
		return remoteText(await remoteJson(ctx.remote, route, body));
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function postRemoteFile(ctx: ToolContext, route: string, name: string, type: string, bytes: Uint8Array): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	if (!ctx.remote) {
		return { ok: false, error: 'This session has no API address for server tools.' };
	}
	try {
		return remoteText(await remoteUpload(ctx.remote, route, { name, type, bytes }));
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export function skillCatalog(skills: Skill[]): string {
	return skills
		.filter(skill => !skill.userInvokedOnly)
		.map(skill => `- ${skill.name}: ${skill.description}`)
		.join('\n');
}

export type { RunOptions };
