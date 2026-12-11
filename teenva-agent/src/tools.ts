import path from 'node:path';
import { capForgeOutput, diffPathArg, failingCheckLines, forgeHeader, pullRequestBase } from './forge.ts';
import { consultHook, type HookHandler } from './hooks.ts';
import { terminalNeedsApproval } from './plan-guard.ts';
import { appendMemory, MEMORY_PATH } from './memories.ts';
import { rankChunks, resolveSearchKind, type SearchIndex } from './search-index.ts';
import type { PendingChild, SubagentRegistry } from './subagents.ts';
import { redactSecrets } from './secrets.ts';
import type { ToolResultCache } from './tool-cache.ts';
import type { AgentMode, Goal, Message, RunOptions, Skill, TeenvaHost, ToolOutcome } from './types.ts';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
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
		case 'delete_file':
			return deleteFile(input, ctx);
		case 'run_terminal':
			return runTerminal(input, ctx);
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
		case 'remember':
			return remember(input, ctx);
		case 'submit_review':
			return submitReview(input);
		default:
			return { success: false, output: `Unknown tool ${name}` };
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
		if (IMAGE_EXTENSIONS.has(path.extname(resolved).toLowerCase()) && !ctx.vision) {
			success = false;
			parts.push(`${filePath}: This model cannot see images. Use a vision-capable model or ask for a text description.`);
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
	return { success, output: parts.join('\n\n'), paths };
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
	const result = await ctx.host.runCommand(command, cwd);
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
		const host = await ctx.host.createWorktree?.(String(index + 1));
		if (!host) {
			return `Attempt ${index + 1}: worktree was not created.`;
		}
		const summary = await ctx.runAttempt(host, `${prompt}\n\nAttempt ${index + 1} of ${count}. Write only inside this worktree.`);
		return `Attempt ${index + 1}: ${summary}`;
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

export function skillCatalog(skills: Skill[]): string {
	return skills
		.filter(skill => !skill.userInvokedOnly)
		.map(skill => `- ${skill.name}: ${skill.description}`)
		.join('\n');
}

export type { RunOptions };
