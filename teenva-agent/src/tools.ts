import os from 'node:os';
import path from 'node:path';
import { capForgeOutput, diffPathArg, failingCheckLines, forgeHeader, pullRequestBase } from './forge.ts';
import type { HookHandler } from './hooks.ts';
import { appendMemory, MEMORY_PATH } from './memories.ts';
import { repoIdForWorkspace, syncMemoriesFromRemote } from './memory-sync.ts';
import { rankChunks, resolveSearchKind, type SearchIndex } from './search-index.ts';
import { remoteJson, remoteText, remoteUpload, type RemoteClient } from './remote.ts';
import {
	acquireEditSlot,
	collectEditChanges,
	countWorktreeCheckouts,
	editSubagentLimit,
	editSubagentsEnabled,
	editWorktreeLimit,
	EDIT_SUBAGENT_BRIEF,
	formatEditResult,
	planPatchApply,
	releaseEditSlot,
	type EditSubagentResult,
} from './edit-subagent.ts';
import type { PendingChild, SubagentProfile, SubagentRegistry } from './subagents.ts';
import { consultHook } from './hooks.ts';
import { leftoverDebugFile } from './debug-markers.ts';
import { planModeBlockReason, terminalNeedsApproval } from './plan-guard.ts';
import { npxTscBlockReason, onDisk } from './npx-tsc.ts';
import { refusedText } from './refusals.ts';
import { redactSecrets } from './secrets.ts';
import type { ToolResultCache } from './tool-cache.ts';
import type { AgentMode, Goal, Message, RunOptions, Skill, TeenvaHost, ToolOutcome, UserQuestion } from './types.ts';
import { isInsideRoots, toolBoundaryReason } from './workspace-boundary.ts';
import { isWorkspaceStatePath } from './workspace-state.ts';
import { commitMessageTool, gitCommitTool, type CommitDeps } from './commit-tool.ts';
import { searchGlobMatches } from './search-glob.ts';
import { parsePorcelain, runTestsTool, type TestToolHost } from './test-tool.ts';
import { toolSwitchOn } from './tool-definitions.ts';
import { findComponentsTool } from './components-tool.ts';
import { uiLintTool } from './ui-lint-tool.ts';
import { ComponentReuseGuard } from './component-reuse-guard.ts';
import { browserToolEnabled, resolveBrowserUrl } from './browser-session.ts';
import { bestPracticesTool } from './best-practices-tool.ts';
import type { BrowserRequest } from './types.ts';

const IMAGE_TYPES: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
};
const AUDIO_TYPES: Record<string, string> = {
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.m4a': 'audio/mp4',
	'.ogg': 'audio/ogg',
	'.webm': 'audio/webm',
	'.flac': 'audio/flac',
};
const RESULT_CAP = 32_000;

export function resolveInWorkspace(root: string, inputPath: string, extraRoots: readonly string[] = [], allowStateRead = false): string | { error: string } {
	const resolved = path.resolve(root, /^~(?=$|[\\/])/.test(inputPath) ? path.join(os.homedir(), inputPath.slice(1)) : inputPath);
	if (isInsideRoots([root, ...extraRoots], resolved) || (allowStateRead && isWorkspaceStatePath(root, resolved))) {
		return resolved;
	}
	return { error: `path is outside the workspace: ${inputPath}. If the user asked for this place, tell them to allow the folder: --allow-dir <folder> in the CLI.` };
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
	/** Debug mode: how often each file had the debug marker when the run started, and the messages from before it. */
	debugAtStart?: ReadonlyMap<string, number>;
	earlierMessages?: readonly Message[];
	filesAtStart: Set<string>;
	ignoreLints: boolean;
	todos: Array<{ id: string; content: string; status: string }>;
	subagentModels: string[];
	subagents: SubagentRegistry;
	pendingChildren: PendingChild[];
	runChild: (input: { profile: SubagentProfile; prompt: string; modelId?: string; resume?: Message[]; recordId: string; host?: TeenvaHost }) => Promise<string>;
	runAttempt: (host: TeenvaHost, prompt: string) => Promise<string>;
	ensureCheckpoint: () => Promise<void>;
	approve?: (action: string) => Promise<boolean>;
	askUser?: (questions: UserQuestion[]) => Promise<string>;
	cache: ToolResultCache;
	hook?: HookHandler;
	goal?: Goal;
	searchIndex?: SearchIndex;
	remote?: RemoteClient;
	/** Names added from the editor's MCP servers for this turn. */
	mcpToolNames: ReadonlySet<string>;
	/** The tool call that is running now. */
	toolCallId?: string;
	/** Headless harness opt-in for read_files/edit/delete_file/run_terminal. */
	harnessTools?: boolean;
	/** Review, security and ui-consistency subagents may read files on every host. */
	reviewer?: boolean;
	/** Blocks a near-duplicate UI component create once per path in this run. */
	componentReuse?: ComponentReuseGuard;
}

/** What reading and searching need. A reviewer outside the agent loop has no more than this. */
export type ReaderContext = Pick<ToolContext, 'host' | 'vision' | 'hook' | 'searchIndex'>;

/** `read_file` and `search` for the editor's independent review. Nothing else runs here, so the review cannot change anything. */
export async function runReviewerTool(name: string, rawInput: unknown, ctx: ReaderContext): Promise<string> {
	const input = asRecord(rawInput);
	try {
		if (name === 'read_file') {
			const file = { ...input, path: input.path ?? input.filePath };
			return capResult(redactSecrets((await readFiles({ files: [file] }, ctx)).output));
		}
		if (name === 'search') {
			return capResult(redactSecrets((await search({ ...input, kind: input.kind === 'files' ? 'files' : 'lexical' }, ctx)).output));
		}
		return `Unknown tool ${name}. Use read_file or search.`;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

async function dispatch(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	switch (name) {
		case 'search':
			return search(input, ctx);
		case 'read_files':
			return ctx.harnessTools || ctx.reviewer ? readFiles(input, ctx) : { success: false, output: `Unknown tool ${name}` };
		case 'edit':
			return ctx.harnessTools ? editFile(input, ctx) : { success: false, output: `Unknown tool ${name}` };
		case 'delete_file':
			return ctx.harnessTools ? deleteFile(input, ctx) : { success: false, output: `Unknown tool ${name}` };
		case 'run_terminal':
			return ctx.harnessTools ? runTerminal(input, ctx) : { success: false, output: `Unknown tool ${name}` };
		case 'read_cached_output':
			return readCachedOutput(input, ctx);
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
		case 'best_practices':
			return bestPracticesTool(input, ctx.host);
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
		case 'apply_task_patch':
			return applyTaskPatch(input, ctx);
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
		case 'remember':
			return remember(input, ctx);
		case 'submit_review':
			return submitReview(input);
		case 'run_tests':
			return runTests(input, ctx);
		case 'commit_message':
			return toolSwitchOn('commit_message') ? commitMessageTool(input, commitDeps(ctx)) : { success: false, output: 'commit_message is turned off (TEENVA_COMMIT_MESSAGE).' };
		case 'find_components':
			return toolSwitchOn('find_components') ? findComponentsTool(input, ctx.host) : { success: false, output: 'find_components is turned off (TEENVA_FIND_COMPONENTS=0).' };
		case 'ui_lint':
			return toolSwitchOn('ui_lint') ? uiLintTool(input, ctx.host) : { success: false, output: 'ui_lint is turned off (TEENVA_UI_LINT=0).' };
		case 'browser':
			return browserTool(input, ctx);
		case 'git_commit':
			return toolSwitchOn('git_commit') ? gitCommitTool(input, commitDeps(ctx)) : { success: false, output: 'git_commit is turned off. Set TEENVA_GIT_COMMIT=1 to allow approved commits.' };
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

async function readFiles(input: Record<string, unknown>, ctx: ReaderContext): Promise<ToolOutcome> {
	const files = Array.isArray(input.files) ? input.files : [];
	if (files.length === 0) {
		return { success: false, output: 'read_files requires files' };
	}
	const parts: string[] = [];
	const paths: string[] = [];
	for (const entry of files.slice(0, 10)) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const record = entry as Record<string, unknown>;
		const rel = String(record.path ?? '');
		const resolved = resolveInWorkspace(ctx.host.workspaceRoot, rel, ctx.host.extraRoots, true);
		if (typeof resolved !== 'string') {
			parts.push(`${rel}: ${resolved.error}`);
			continue;
		}
		const lower = rel.toLowerCase();
		if (!ctx.vision && IMAGE_TYPES[path.extname(lower)]) {
			parts.push(`${rel}: image read refused while vision is off`);
			continue;
		}
		const readGate = await consultHook(ctx.hook, { event: 'beforeReadFile', path: rel, tool: 'read_files' }, false);
		if (!readGate.proceed) {
			parts.push(`${rel}: ${readGate.note || 'read blocked by a hook'}`);
			continue;
		}
		try {
			const content = await ctx.host.readFile(resolved);
			const start = Math.max(1, Number(record.startLine ?? record.start_line ?? 1) || 1);
			const end = Math.max(start, Number(record.endLine ?? record.end_line ?? start + 399) || start + 399);
			const lines = content.split('\n');
			const slice = lines.slice(start - 1, Math.min(end, start + 399)).map((line, index) => `${start + index}|${line}`);
			parts.push(`// ${rel}:${start}-${start + slice.length - 1}\n${slice.join('\n')}`);
			paths.push(resolved);
		} catch (error) {
			parts.push(`${rel}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { success: parts.length > 0, output: parts.join('\n\n') || 'No files read.', paths };
}

async function editFile(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `edit is not available in ${ctx.mode} mode` };
	}
	const rel = String(input.path ?? '');
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, rel, ctx.host.extraRoots);
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	const replacements: Array<{ old: string; new: string }> = [];
	if (typeof input.old === 'string' && typeof input.new === 'string') {
		replacements.push({ old: input.old, new: input.new });
	}
	if (Array.isArray(input.replacements)) {
		for (const item of input.replacements) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const record = item as Record<string, unknown>;
			if (typeof record.old === 'string' && typeof record.new === 'string') {
				replacements.push({ old: record.old, new: record.new });
			}
		}
	}
	if (replacements.length === 0 && typeof input.content === 'string') {
		const exists = await ctx.host.fileExists(resolved);
		if (!exists) {
			const blocked = await ctx.componentReuse?.blockCreate(ctx.host, rel, input.content);
			if (blocked) {
				return { success: false, output: blocked };
			}
		}
		await ctx.ensureCheckpoint();
		await ctx.host.writeFile(resolved, input.content);
		ctx.filesWritten.add(resolved);
		return { success: true, output: exists ? `Wrote ${rel}` : `Created ${rel}`, paths: [resolved] };
	}
	if (replacements.length === 0) {
		return { success: false, output: 'edit requires old/new, replacements, or content' };
	}
	let content: string;
	try {
		content = await ctx.host.readFile(resolved);
	} catch {
		if (replacements.length === 1 && replacements[0].old === '') {
			const blocked = await ctx.componentReuse?.blockCreate(ctx.host, rel, replacements[0].new);
			if (blocked) {
				return { success: false, output: blocked };
			}
			await ctx.ensureCheckpoint();
			await ctx.host.writeFile(resolved, replacements[0].new);
			ctx.filesWritten.add(resolved);
			return { success: true, output: `Created ${rel}`, paths: [resolved] };
		}
		return { success: false, output: `file not found: ${rel}` };
	}
	let next = content;
	for (const replacement of replacements) {
		if (replacement.old === '') {
			return { success: false, output: 'empty old text only creates a missing file' };
		}
		const count = next.split(replacement.old).length - 1;
		if (count === 0) {
			return { success: false, output: `edit refused: old text not found in ${rel}` };
		}
		if (count > 1) {
			return { success: false, output: `edit refused: old text matched ${count} times in ${rel}; make the old string unique` };
		}
		next = next.replace(replacement.old, replacement.new);
	}
	if (next === content) {
		return { success: false, output: `edit made no changes in ${rel}` };
	}
	await ctx.ensureCheckpoint();
	await ctx.host.writeFile(resolved, next);
	ctx.filesWritten.add(resolved);
	await consultHook(ctx.hook, { event: 'afterFileEdit', path: rel, tool: 'edit' }, false);
	return { success: true, output: `Edited ${rel} (${replacements.length} replacement(s))`, paths: [resolved] };
}

async function deleteFile(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `delete_file is not available in ${ctx.mode} mode` };
	}
	const rel = String(input.path ?? '');
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, rel, ctx.host.extraRoots);
	if (typeof resolved !== 'string') {
		return { success: false, output: resolved.error };
	}
	const allowed = ctx.approve ? await ctx.approve(`delete ${rel}`) : false;
	if (!allowed) {
		return { success: false, output: refusedText('delete_file', !!ctx.approve) };
	}
	await ctx.ensureCheckpoint();
	await ctx.host.deleteFile(resolved);
	ctx.filesWritten.add(resolved);
	return { success: true, output: `Deleted ${rel}`, paths: [resolved] };
}

async function runTerminal(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const command = String(input.command ?? '').trim();
	if (ctx.mode === 'ask') {
		return { success: false, output: 'run_terminal is not available in ask mode' };
	}
	if (ctx.mode === 'plan') {
		const blocked = planModeBlockReason(command) || 'run_terminal is not available in plan mode';
		return { success: false, output: blocked };
	}
	if (!command) {
		return { success: false, output: 'run_terminal requires command' };
	}
	const outside = toolBoundaryReason([ctx.host.workspaceRoot, ...ctx.host.extraRoots ?? []], 'run_terminal', { command, cwd: input.cwd });
	if (outside) {
		return { success: false, output: outside };
	}
	const wrongPackage = await npxTscBlockReason(command, path.resolve(ctx.host.workspaceRoot, typeof input.cwd === 'string' ? input.cwd : ''), file => onDisk(ctx.host, file));
	if (wrongPackage) {
		return { success: false, output: wrongPackage };
	}
	if (terminalNeedsApproval(command)) {
		const allowed = ctx.approve ? await ctx.approve(`run ${command}`) : false;
		if (!allowed) {
			return { success: false, output: refusedText('run_terminal', !!ctx.approve) };
		}
	}
	const cwd = typeof input.cwd === 'string' ? input.cwd : ctx.host.workspaceRoot;
	const timeoutMs = typeof input.timeout_ms === 'number' ? input.timeout_ms : undefined;
	const background = input.mode === 'async' || input.background === true;
	const result = await ctx.host.runCommand(command, cwd, { timeoutMs, background, toolCallId: ctx.toolCallId });
	return {
		success: result.exitCode === 0,
		output: `$ ${command}\nexit ${result.exitCode}\n${result.output}${result.sessionId ? `\nsession ${result.sessionId}` : ''}`,
	};
}

async function search(input: Record<string, unknown>, ctx: ReaderContext): Promise<ToolOutcome> {
	const query = String(input.query ?? '');
	if (!query) {
		return { success: false, output: 'search requires a query' };
	}
	const scope = typeof input.path === 'string' ? input.path : undefined;
	const glob = typeof input.glob === 'string' ? input.glob : undefined;
	if (input.kind === 'files') {
		const found = await filesByName(ctx.host, query, glob, scope);
		return { success: true, output: `Search: file names.\n${fileNameReport(found, MAX_NAME_HITS) || 'No file has a matching name.'}` };
	}
	const decision = resolveSearchKind({
		requested: typeof input.kind === 'string' ? input.kind : undefined,
		query,
		index: ctx.searchIndex,
	});
	if (decision.kind === 'semantic' && ctx.searchIndex) {
		const hits = rankChunks(query, chunksInScope(ctx.searchIndex.chunks, ctx.host.workspaceRoot, scope, glob));
		if (hits.length > 0) {
			const body = hits.map(chunk => `${chunk.path}:${chunk.startLine}: ${chunk.symbol}`).join('\n');
			return { success: true, output: `${decision.note}\n${body}`, paths: scope ? [scope] : hits.map(chunk => chunk.path) };
		}
		const output = await ctx.host.search({ query, glob, path: scope });
		return { success: true, output: `Search: lexical. Semantic index had no confident hit.\n${output}`, paths: scope ? [scope] : undefined };
	}
	const output = await ctx.host.search({ query, glob, path: scope });
	const hint = output.startsWith('No matches') ? await noMatchHint(ctx.host, query, glob, scope) : '';
	return { success: true, output: `${decision.note}\n${output}${hint}`, paths: scope ? [scope] : undefined };
}

const MAX_NAME_HITS = 100;
const MAX_HINT_FILES = 10;

/** Workspace files whose name or path matches the query, which is a glob or a part of the path. Relative to the root. */
async function filesByName(host: TeenvaHost, query: string | undefined, glob: string | undefined, scope: string | undefined): Promise<string[]> {
	const root = host.workspaceRoot;
	const paths = await host.listPaths?.() ?? (await host.listFiles()).map(file => file.path);
	const wanted = query?.trim().toLowerCase();
	const isGlob = wanted !== undefined && /[*?{]/.test(wanted);
	return paths
		.map(file => path.relative(root, file).split(path.sep).join('/'))
		.filter(file => !file.startsWith('../') && !file.startsWith('.teenva/')
			&& (!scope || `${root}/${file}`.includes(scope.replace(/^\.\//, '')))
			&& (!glob || searchGlobMatches(root, file, glob))
			&& (wanted === undefined || (isGlob ? searchGlobMatches(root, file.toLowerCase(), wanted) : file.toLowerCase().includes(wanted))))
		.sort();
}

function fileNameReport(files: readonly string[], limit: number): string {
	const more = files.length > limit ? `\n... and ${files.length - limit} more. Narrow the query.` : '';
	return `${files.slice(0, limit).join('\n')}${more}`;
}

/** Search looks inside files. When nothing is found, say which files the call was about, so a wrong query is not read as a missing file. */
async function noMatchHint(host: TeenvaHost, query: string, glob: string | undefined, scope: string | undefined): Promise<string> {
	const named = await filesByName(host, query, undefined, scope);
	if (named.length > 0) {
		return `\nNo file contains this text, but these files have a matching name:\n${fileNameReport(named, MAX_HINT_FILES)}`;
	}
	if (!glob) {
		return '';
	}
	const searched = await filesByName(host, undefined, glob, scope);
	return searched.length > 0 ? `\nThese files were searched and do not contain the text:\n${fileNameReport(searched, MAX_HINT_FILES)}` : '\nNo file matches the glob.';
}

function chunksInScope(chunks: SearchIndex['chunks'], root: string, scope: string | undefined, glob: string | undefined): SearchIndex['chunks'] {
	return chunks.filter(chunk => {
		if (scope && !chunk.path.includes(scope)) {
			return false;
		}
		return !glob || searchGlobMatches(root, chunk.path, glob);
	});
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
	if (working.exitCode !== 0) {
		return { success: false, output: `${forgeHeader()}\n${working.output}` };
	}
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
		return { success: false, output: refusedText('create_pull_request', !!ctx.approve) };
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
	if (result.exitCode !== 0 && file === 'git') {
		const reason = result.output.trim() || 'git could not be started. It may not be installed.';
		return { exitCode: result.exitCode, output: capForgeOutput(`git gave no answer, so it is not known whether there are changes. Do not say that there are none.\n${reason}`) };
	}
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
		const marked = leftoverDebugFile(await ctx.host.listFiles(), ctx.debugAtStart ?? new Map(), ctx.earlierMessages ?? []);
		if (marked) {
			return {
				success: false,
				output: `finish blocked: ${marked} still contains TEENVA_DEBUG. Remove the temporary log first.`,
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
	if (ctx.askUser) {
		const asked = (questions.length > 0 ? questions.map(item => asRecord(item)) : [asRecord({ prompt: question })])
			.map((item, index) => ({
				id: String(item?.id ?? `q${index + 1}`),
				prompt: String(item?.prompt ?? '').trim(),
				options: Array.isArray(item?.options) ? item.options.map(option => String(option)) : [],
			}))
			.filter(item => item.prompt);
		return { success: true, output: await ctx.askUser(asked) };
	}
	if (!ctx.approve) {
		return { success: true, output: 'Waiting for the user is a host concern. Questions were recorded.' };
	}
	const choices = Array.isArray(first?.options) ? first.options.map(option => String(option)).join(', ') : '';
	const detail = choices ? `${question} (${choices})` : question;
	const allowed = await ctx.approve(detail);
	return {
		success: true,
		output: allowed ? `The user approved: ${detail}` : `The user said no: ${detail}`,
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
	const profile = input.profile === 'review' || input.profile === 'security' || input.profile === 'ui-consistency' || input.profile === 'explore' || input.profile === 'edit' ? input.profile : undefined;
	if (!profile) {
		return { success: false, output: 'task profile must be explore, review, security, ui-consistency or edit.' };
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
	if (profile === 'edit') {
		return editTask(input, prompt, modelId, ctx);
	}
	if (input.background === true) {
		const record = ctx.subagents.create(profile);
		ctx.pendingChildren.push({ record, prompt, modelId });
		return { success: true, output: `Subagent ${record.id} is running.` };
	}
	const record = ctx.subagents.create(profile);
	const output = await ctx.runChild({ profile, prompt, modelId, recordId: record.id });
	return { success: true, output: `Subagent ${record.id}\n${output}` };
}

/** An edit subagent works in its own worktree checkout and hands back a patch. The parent tree is not touched. */
async function editTask(input: Record<string, unknown>, prompt: string, modelId: string | undefined, ctx: ToolContext): Promise<ToolOutcome> {
	if (!editSubagentsEnabled()) {
		return { success: false, output: 'Edit subagents are turned off (TEENVA_EDIT_SUBAGENTS=0). Use explore, review, security or ui-consistency, or make the change here.' };
	}
	if (ctx.mode !== 'agent' && ctx.mode !== 'debug') {
		return { success: false, output: `Edit subagents are not available in ${ctx.mode} mode.` };
	}
	if (input.background === true) {
		return { success: false, output: 'Edit subagents run in the foreground so the checkout is cleaned up when they finish. Drop background.' };
	}
	if (!ctx.host.createWorktree || !ctx.host.removeWorktree) {
		return { success: false, output: 'Edit subagents need a host that can create a worktree. This session stays on the current tree.' };
	}
	const checkout = await countWorktreeCheckouts(ctx.host.workspaceRoot);
	if (checkout >= editWorktreeLimit()) {
		return { success: false, output: `Edit subagent refused: ${checkout} worktree checkouts already exist beside this repository (limit ${editWorktreeLimit()}). Remove old ones in .teenva-worktrees first.` };
	}
	if (!acquireEditSlot()) {
		return { success: false, output: `Edit subagent refused: ${editSubagentLimit()} edit subagents are already running. Wait for one to finish.` };
	}
	const record = ctx.subagents.create('edit');
	let worktree: TeenvaHost | undefined;
	try {
		try {
			worktree = await ctx.host.createWorktree(`edit-${record.id}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const reason = /needs a git repository/.test(message)
				? 'edit subagents need a git repository and git on PATH. This session stays on the current tree.'
				: message;
			return { success: false, output: `Edit subagent refused: ${reason}` };
		}
		if (path.resolve(worktree.workspaceRoot) === path.resolve(ctx.host.workspaceRoot)) {
			worktree = undefined;
			return { success: false, output: 'Edit subagent refused: the checkout must not be the parent working tree.' };
		}
		const text = await ctx.runChild({
			profile: 'edit',
			prompt: `${EDIT_SUBAGENT_BRIEF}\n\nTask:\n${prompt}`,
			modelId,
			recordId: record.id,
			host: worktree,
		});
		const collected = await collectEditChanges(worktree);
		if (!collected.ok) {
			return { success: false, output: `Subagent ${record.id} (edit) finished, but its changes could not be read: ${collected.error}\n${text}` };
		}
		const result: EditSubagentResult = {
			summary: text,
			patch: collected.patch,
			patchTruncated: collected.patchTruncated,
			files: collected.files,
			skipped: collected.skipped,
			interrupted: record.aborted,
			applied: false,
		};
		const check = typeof input.check === 'string' ? input.check.trim() : '';
		if (check && !record.aborted) {
			const ran = await runTerminal({ command: check, timeout_ms: 120_000 }, { ...ctx, host: worktree });
			const exit = /\nexit (-?\d+)\n/.exec(ran.output);
			result.check = { command: check, exitCode: exit ? Number(exit[1]) : undefined, output: ran.output };
		}
		record.edit = result;
		return { success: true, output: formatEditResult(record.id, result) };
	} finally {
		releaseEditSlot();
		if (worktree) {
			try {
				await ctx.host.removeWorktree?.(worktree);
			} catch {
				// The checkout is beside the repository. A leftover is counted against the worktree limit.
			}
		}
	}
}

/** Write an edit subagent's result into this workspace, after checking that no file changed underneath it. */
async function applyTaskPatch(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode !== 'agent' && ctx.mode !== 'debug') {
		return { success: false, output: `apply_task_patch is not available in ${ctx.mode} mode` };
	}
	const id = String(input.id ?? '').trim();
	const record = ctx.subagents.get(id);
	if (!record || record.profile !== 'edit' || !record.edit) {
		return { success: false, output: `${id || 'apply_task_patch'}: no edit subagent result with that id.` };
	}
	const result = record.edit;
	if (result.files.length === 0) {
		return { success: false, output: `${id} changed no files that can be applied.` };
	}
	const root = ctx.host.workspaceRoot;
	const resolve = (relative: string) => resolveInWorkspace(root, relative);
	for (const file of result.files) {
		const resolved = resolve(file.path);
		if (typeof resolved !== 'string') {
			return { success: false, output: `apply_task_patch refused: ${resolved.error}` };
		}
	}
	const plan = await planPatchApply(result.files, async relative => {
		const resolved = resolve(relative);
		if (typeof resolved !== 'string' || !await ctx.host.fileExists(resolved)) {
			return null;
		}
		return ctx.host.readFile(resolved);
	});
	if (plan.conflicts.length > 0) {
		return {
			success: false,
			output: `apply_task_patch refused, nothing was written. Conflicts:\n${plan.conflicts.map(line => `- ${line}`).join('\n')}\nMerge by hand, or start a new edit subagent from the current state.`,
		};
	}
	const deletions = plan.writes.filter(file => file.next === null);
	if (deletions.length > 0) {
		const allowed = ctx.approve ? await ctx.approve(`apply ${id}: delete ${deletions.map(file => file.path).join(', ')}`) : false;
		if (!allowed) {
			return { success: false, output: 'apply_task_patch deletes files and was not approved. Nothing was written.' };
		}
	}
	if (plan.writes.length === 0) {
		result.applied = true;
		return { success: true, output: `${id}: this workspace already matches the patch. Nothing to write.` };
	}
	await ctx.ensureCheckpoint();
	const paths: string[] = [];
	for (const file of plan.writes) {
		const resolved = resolve(file.path);
		if (typeof resolved !== 'string') {
			continue;
		}
		if (file.next === null) {
			await ctx.host.deleteFile(resolved);
		} else {
			await ctx.host.writeFile(resolved, file.next);
		}
		ctx.filesWritten.add(resolved);
		paths.push(resolved);
	}
	result.applied = true;
	const left = result.skipped.length > 0 ? ` Not carried back: ${result.skipped.join('; ')}.` : '';
	return {
		success: true,
		output: `Applied ${id}: ${plan.writes.map(file => `${file.status} ${file.path}`).join(', ')}.${plan.satisfied.length > 0 ? ` Already present: ${plan.satisfied.join(', ')}.` : ''}${left}`,
		paths,
	};
}

async function resumeTask(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	const id = String(input.id ?? '');
	const prompt = String(input.prompt ?? '').trim();
	const record = ctx.subagents.get(id);
	if (!record) {
		return { success: false, output: `Unknown subagent ${id}.` };
	}
	if (record.profile === 'edit') {
		return { success: false, output: `${id} is an edit subagent. Its checkout was removed when it finished. Start a new task.` };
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
	try {
		await syncMemoriesFromRemote(ctx.host, ctx.remote, repoIdForWorkspace(ctx.host.workspaceRoot));
	} catch {
		// Offline or unsigned: the local cache still holds the fact.
	}
	return { success: true, output: `Remembered: ${fact.trim()}`, paths: [MEMORY_PATH] };
}

function submitReview(input: Record<string, unknown>): ToolOutcome {
	if (!Array.isArray(input.findings)) {
		return { success: false, output: 'submit_review requires findings. Pass an empty list when there is nothing to report.' };
	}
	const findings = input.findings;
	if (findings.length === 0) {
		return { success: true, output: 'No findings', endRun: true };
	}
	const security = findings.some(finding => {
		const record = asRecord(finding);
		return Boolean(record.id || record.cwe || record.owasp || record.fix);
	});
	if (security) {
		const rows = ['| Id | Severity | CWE | OWASP | Location | Finding | Fix |', '| --- | --- | --- | --- | --- | --- | --- |'];
		for (const finding of findings) {
			const record = asRecord(finding);
			const cell = (value: unknown) => String(value ?? '-').replace(/\|/g, '/').replace(/\s+/g, ' ').trim() || '-';
			rows.push(`| ${cell(record.id)} | ${cell(record.severity)} | ${cell(record.cwe)} | ${cell(record.owasp)} | ${cell(record.location)} | ${cell(record.finding)} | ${cell(record.fix)} |`);
		}
		return { success: true, output: rows.join('\n'), endRun: true };
	}
	const lines = ['| Severity | Location | Finding |', '| --- | --- | --- |'];
	for (const finding of findings) {
		const record = asRecord(finding);
		lines.push(`| ${record.severity} | ${record.location} | ${record.finding} |`);
	}
	return { success: true, output: lines.join('\n'), endRun: true };
}

function asRecord(value: unknown): Record<string, unknown> {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return {};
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

async function loadWorkspaceBytes(filePath: string, ctx: ToolContext): Promise<{ name: string; type: string; bytes: Uint8Array } | { error: string }> {
	const resolved = resolveInWorkspace(ctx.host.workspaceRoot, filePath, [], true);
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

function commitDeps(ctx: ToolContext): CommitDeps {
	return {
		root: ctx.host.workspaceRoot,
		mode: ctx.mode,
		runArgv: ctx.host.runArgv ? (file, args, cwd) => ctx.host.runArgv!(file, args, cwd) : undefined,
		approve: ctx.approve,
		filesWritten: ctx.filesWritten,
	};
}

async function runTests(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (ctx.mode === 'ask' || ctx.mode === 'plan') {
		return { success: false, output: `run_tests is not available in ${ctx.mode} mode` };
	}
	if (!toolSwitchOn('run_tests')) {
		return { success: false, output: 'run_tests is turned off (TEENVA_RUN_TESTS).' };
	}
	const host = ctx.host;
	if (!host.runArgv) {
		return { success: false, output: 'This host cannot run test commands. Use run_terminal with the project test command.' };
	}
	const root = host.workspaceRoot;
	const outside = toolBoundaryReason([root], 'run_tests', { cwd: root });
	if (outside) {
		return { success: false, output: outside };
	}
	const rel = (absolute: string): string => path.relative(root, absolute).split(path.sep).join('/');
	const toolHost: TestToolHost = {
		root,
		listFiles: async () => (await host.listFiles()).map(file => ({ path: rel(file.path), content: file.content })).filter(file => !file.path.startsWith('..') && !/(?:^|\/)(?:node_modules|\.git|dist|out|build|target|\.venv|venv|__pycache__)\//.test(file.path)),
		exists: async relative => host.fileExists(path.join(root, relative)),
		read: async relative => {
			try {
				return await host.readFile(path.join(root, relative));
			} catch {
				return undefined;
			}
		},
		changedFiles: async () => {
			const written = [...ctx.filesWritten].map(rel).filter(file => !file.startsWith('..'));
			const status = await host.runArgv!('git', ['status', '--porcelain', '-z', '-uall'], root).catch(() => ({ exitCode: 1, output: '' }));
			return [...new Set([...written, ...(status.exitCode === 0 ? parsePorcelain(status.output) : [])])];
		},
		run: async (argv, cwd, timeoutMs) => host.runArgv!(argv.file, argv.args, path.join(root, cwd), { timeoutMs }),
		importersOf: host.importersOf ? file => host.importersOf!(file) : undefined,
	};
	return runTestsTool({
		// Search and read results can show absolute paths. One inside the workspace is the same file as its relative form.
		files: Array.isArray(input.files)
			? (input.files as unknown[]).map(item => typeof item === 'string' && path.isAbsolute(item) && !rel(item).startsWith('..') ? rel(item) : item) as string[]
			: undefined,
		pattern: input.pattern as string | undefined,
		changed: typeof input.changed === 'boolean' ? input.changed : undefined,
	}, toolHost);
}

const BROWSER_READ_ACTIONS = new Set(['open', 'navigate', 'snapshot', 'screenshot', 'a11y_audit']);
const BROWSER_WRITE_ACTIONS = new Set(['click', 'type']);

async function browserTool(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
	if (!toolSwitchOn('browser') || !browserToolEnabled()) {
		return { success: false, output: 'browser is turned off (TEENVA_BROWSER=0).' };
	}
	if (!ctx.host.browser) {
		return { success: false, output: 'browser is not available on this host (Playwright is not wired).' };
	}
	const action = typeof input.action === 'string' ? input.action : '';
	if (!BROWSER_READ_ACTIONS.has(action) && !BROWSER_WRITE_ACTIONS.has(action)) {
		return { success: false, output: 'browser needs action: open, navigate, snapshot, click, type, screenshot, or a11y_audit.' };
	}
	if ((ctx.mode === 'ask' || ctx.mode === 'plan') && BROWSER_WRITE_ACTIONS.has(action)) {
		return { success: false, output: `browser ${action} is not available in ${ctx.mode} mode` };
	}
	const request: BrowserRequest = { action: action as BrowserRequest['action'] };
	if (action === 'open' || action === 'navigate') {
		const resolved = resolveBrowserUrl(ctx.host.workspaceRoot, typeof input.url === 'string' ? input.url : undefined);
		if (typeof resolved !== 'string') {
			return { success: false, output: resolved.error };
		}
		request.url = resolved;
	}
	if (typeof input.selector === 'string') {
		request.selector = input.selector;
	}
	if (typeof input.text === 'string') {
		request.text = input.text;
	}
	if (input.viewport && typeof input.viewport === 'object') {
		const view = input.viewport as Record<string, unknown>;
		const width = Number(view.width);
		const height = Number(view.height);
		if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
			request.viewport = { width: Math.min(Math.floor(width), 4_000), height: Math.min(Math.floor(height), 4_000) };
		}
	}
	if (Array.isArray(input.tags)) {
		request.tags = input.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 20);
	}
	const result = await ctx.host.browser(request);
	const failed = /^browser failed:|^a11y audit failed:/i.test(result.output);
	return {
		success: !failed,
		output: result.output,
		images: result.image ? [result.image] : undefined,
	};
}

export function skillCatalog(skills: Skill[]): string {
	return skills
		.filter(skill => !skill.userInvokedOnly)
		.map(skill => {
			const body = String(skill.body || '').trim();
			const excerpt = body ? `\n${body.slice(0, 1200)}` : '';
			return `- ${skill.name}: ${skill.description}${excerpt}`;
		})
		.join('\n');
}

export type { RunOptions };
