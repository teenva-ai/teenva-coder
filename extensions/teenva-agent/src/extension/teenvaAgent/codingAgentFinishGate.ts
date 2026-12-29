/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { FinishGuard } from '../../../../../teenva-agent/src/finish-guard.ts';
import { currentFinishReviewBackend, type FinishReviewBackend } from '../../../../../teenva-agent/src/finish-review.ts';
import { captureQualityBaseline, checkQuality, formatQuality, QualityBaseline } from '../../../../../teenva-agent/src/index.ts';
import { goalFromPrompt } from '../../../../../teenva-agent/src/goals.ts';
import { StaleRenameGuard, editsFromPatch, publishedLedgerFor, readWorkspaceFiles, renamesFromDiff, type DetectedRename, type EditRecord, type ScanFile } from '../../../../../teenva-agent/src/rename-check.ts';
import { openTodosWarning } from '../../../../../teenva-agent/src/todo-check.ts';
import type { Goal } from '../../../../../teenva-agent/src/types.ts';
import { finishChecksEnabled, openTodosEnabled, staleRenamesEnabled } from './codingAgentGuardSettings';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { knowledgeFinishAdvice } from './knowledgeSession';
import { teenvaKnowledgeInjection } from './teenvaSettings';
import { getBackendBoost } from './teenvaBackend';
import { ensureWorkspaceCodeIndex } from './workspaceSearchIndex';

/** Workbench `task_complete` calls this before it reports success. */
export const TASK_COMPLETE_GATE_COMMAND = 'teenva.ai.taskCompleteGate';

export interface FinishGateFileRef {
	uri: string;
	path: string;
}

export interface FinishGateDiagnostic {
	path: string;
	message: string;
}

/** Facts the task_complete tool can already see, plus file reads this gate performs. */
export interface TaskCompleteGateInput {
	/** True when task_complete could read the chat request, including its mode name. */
	requestSeen?: boolean;
	modeName?: string;
	/** Omitted when the user prompt for this turn could not be read. */
	prompt?: string;
	/** Omitted when the files touched in this turn could not be listed. An empty list means none were recorded. */
	touchedFiles?: FinishGateFileRef[];
	/** Omitted when diagnostics for those files could not be read. */
	diagnostics?: FinishGateDiagnostic[];
	/** Identifies the turn, so each nudge is shown once per turn. Without it the prompt text is the key. */
	requestId?: string;
	/** Text of a file from before this turn: empty when it is new, undefined when it is not known. */
	textBefore?: (file: string) => string | undefined;
	/** The `summary` argument of task_complete: the final answer. */
	summary?: string;
	/** Assistant text of this turn so far, oldest first. The requirements checklist is looked for here. */
	assistantTexts?: string[];
	/** The session todo list, when the caller has it. */
	todos?: Array<{ content: string; status: string }>;
	/** Unified diff of the turn, when the caller can produce one. Only the L1 review reads it. */
	diff?: string;
	/** Lines added plus removed in this turn, when known. */
	changedLines?: number;
	/** Renames the caller already knows about. Without it they come from the loop's published edits, or from `diff`. */
	renames?: Array<{ from: string; to: string; paths?: string[] }>;
	/** Chat session id, so knowledge finish advice uses the correct ledger when several chats share a prompt. */
	sessionId?: string;
	/** Workspace root paired with `sessionId` for the knowledge session map. */
	workspaceRoot?: string;
}

export interface FinishGateFile {
	path: string;
	content?: string;
	readError?: boolean;
}

export interface GoalFileFact {
	id: string;
	path: string;
	resolveError?: string;
	exists: boolean;
	content?: string;
	readError?: string;
}

export interface FinishGateDecision {
	refusal?: string;
	unreachable: string[];
	/**
	 * Teenva Knowledge: problems the edits of this task brought in, with file and line. No general rules.
	 * Appended to the result of `task_complete`. It is never a reason to refuse, so it only appears when nothing else did,
	 * or rides along inside a refusal another check sends anyway.
	 */
	advice?: string;
}

/**
 * One guard per turn, so the requirements and review nudges are each shown at most once and the model can
 * finish on its next attempt. Bounded so a long session does not grow it without end.
 */
const turnGuards = new Map<string, FinishGuard>();
const MAX_TURN_GUARDS = 64;

function turnGuard(key: string): FinishGuard {
	let guard = turnGuards.get(key);
	if (!guard) {
		guard = new FinishGuard({ verify: false });
		turnGuards.set(key, guard);
		if (turnGuards.size > MAX_TURN_GUARDS) {
			turnGuards.delete(turnGuards.keys().next().value as string);
		}
	}
	return guard;
}

function turnKey(input: TaskCompleteGateInput): string | undefined {
	if (input.requestId) {
		return `r:${input.requestId}`;
	}
	return input.prompt === undefined ? undefined : `p:${input.prompt.length}:${input.prompt.slice(0, 200)}`;
}

const turnStaleGuards = new Map<string, StaleRenameGuard>();

function staleGuard(key: string): StaleRenameGuard {
	let guard = turnStaleGuards.get(key);
	if (!guard) {
		guard = new StaleRenameGuard();
		turnStaleGuards.set(key, guard);
		if (turnStaleGuards.size > MAX_TURN_GUARDS) {
			turnStaleGuards.delete(turnStaleGuards.keys().next().value as string);
		}
	}
	return guard;
}

/**
 * Todos still not started or in progress at the finish. Refuses once with up to 8 of them, then only adds a note.
 * Plan and Ask turns, a turn that changed no files (the list may be left over from an earlier turn), an empty
 * list and a closed list never trigger it. Without a turn id it can only warn.
 */
export function openTodosCheck(input: TaskCompleteGateInput): { refusal?: string; warning?: string } {
	if (!openTodosEnabled() || !input.todos || input.todos.length === 0) {
		return {};
	}
	const mode = agentModeFromChatMode(input.modeName);
	if (mode === 'plan' || mode === 'ask' || (input.touchedFiles !== undefined && input.touchedFiles.length === 0)) {
		return {};
	}
	try {
		const key = turnKey(input);
		if (key === undefined) {
			return { warning: openTodosWarning(input.todos) };
		}
		const guard = turnGuard(key);
		const nudge = guard.openTodos({ todos: input.todos });
		return nudge ? { refusal: nudge } : { warning: guard.openTodosNote({ todos: input.todos }) };
	} catch {
		return {};
	}
}

/** Drops the remembered nudges. Tests call it between cases. */
export function resetFinishGateLedger(): void {
	turnGuards.clear();
	turnStaleGuards.clear();
}

function renamesForTurn(input: TaskCompleteGateInput): { renames: DetectedRename[]; edits?: readonly EditRecord[] } {
	const touched = (input.touchedFiles ?? []).map(file => file.path);
	const ledger = touched.length > 0 ? publishedLedgerFor(touched) : undefined;
	const published = ledger?.renames ?? [];
	if (published.length > 0) {
		return { renames: published, edits: ledger?.all };
	}
	if (input.diff) {
		const fromDiff = renamesFromDiff(input.diff);
		if (fromDiff.length > 0) {
			return { renames: fromDiff, edits: editsFromPatch(input.diff) };
		}
	}
	return { renames: (input.renames ?? []).map(rename => ({ from: rename.from, to: rename.to, kind: 'function' as const, paths: rename.paths ?? [], local: false })) };
}

/** Files of the open workspace folders, with unsaved editor text in place of the disk copy. */
async function workspaceScanFiles(): Promise<ScanFile[]> {
	const overrides = new Map<string, string>();
	for (const document of vscode.workspace.textDocuments ?? []) {
		if (document.isDirty && document.uri.scheme === 'file') {
			overrides.set(document.uri.fsPath, document.getText());
		}
	}
	const files: ScanFile[] = [];
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		files.push(...await readWorkspaceFiles(folder.uri.fsPath, { overrides }));
	}
	return files;
}

/**
 * After a rename, refuses once with the places that still use the old name; later it only adds a note. A turn with no
 * rename never reads the workspace. A failure here is advice that could not be given and never stops the finish.
 */
export async function staleRenameCheck(input: TaskCompleteGateInput, readFiles: () => Promise<Iterable<ScanFile>> = workspaceScanFiles): Promise<{ refusal?: string; warning?: string }> {
	if (!staleRenamesEnabled()) {
		return {};
	}
	try {
		const { renames, edits } = renamesForTurn(input);
		if (renames.length === 0) {
			return {};
		}
		const key = turnKey(input);
		const guard = key === undefined ? new StaleRenameGuard({ warnOnly: true }) : staleGuard(key);
		const result = await guard.check({
			renames,
			files: readFiles,
			root: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			texts: [input.summary, ...(input.assistantTexts ?? [])],
			edits,
		});
		return { refusal: result.nudge, warning: result.warning };
	} catch {
		return {};
	}
}

/** Reviews the changed code files in a separate request. Undefined when it did not run or did not work: the usual review step follows. */
export type IndependentReview = (files: readonly string[]) => Promise<{ nudge?: string } | undefined>;

/**
 * Requirements first, then review. Runs only when the hard checks passed, so a nudge is never spent on a call
 * that was refused for another reason. `backend` is injected for tests; the editor uses the registered provider.
 */
export async function finishGateSoftChecks(input: TaskCompleteGateInput, backend?: FinishReviewBackend, independent?: IndependentReview): Promise<string | undefined> {
	const key = turnKey(input);
	if (key === undefined || !finishChecksEnabled() || input.touchedFiles === undefined) {
		return undefined;
	}
	const guard = turnGuard(key);
	const changedFiles = input.touchedFiles.filter(file => !/\.(?:md|mdx|txt|rst|adoc)$/i.test(file.path));
	const base = {
		prompt: input.prompt,
		changedFiles: changedFiles.length,
		changedLines: input.changedLines,
		changedPaths: changedFiles.map(file => file.path),
		assistantTexts: input.assistantTexts,
		todos: input.todos,
		finalText: input.summary,
		backend: backend ?? currentFinishReviewBackend() ?? getBackendBoost(),
	};
	const requirements = guard.requirements(base);
	if (requirements) {
		return requirements;
	}
	const outside = await independent?.(changedFiles.map(file => file.path));
	if (outside) {
		guard.markReviewed();
		if (outside.nudge) {
			return outside.nudge;
		}
	}
	const reviewed = await guard.review({ ...base, diff: async () => input.diff ?? await syntheticDiff(changedFiles) });
	if (reviewed) {
		return reviewed;
	}
	return guard.quality({ ...base, quality: () => qualityNudge(changedFiles.map(file => file.path), input.textBefore) });
}

/** One more branch in a long function is not worth another step. */
const CLEAR_GROWTH = 1.2;

/**
 * Static size and complexity check of the files this turn changed. A file with an earlier measurement reports only what
 * got worse. A file without one reports everything far over a limit, old or new, so the text says that.
 * With `textBefore` the file is compared with how it was before this turn, and only clear growth is reported.
 */
async function qualityNudge(paths: readonly string[], textBefore?: (file: string) => string | undefined): Promise<string | undefined> {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	if (!root || paths.length === 0) {
		return undefined;
	}
	const index = await ensureWorkspaceCodeIndex(root);
	const context = { reader: index.intel, root };
	if (textBefore) {
		const baseline = new QualityBaseline();
		const files = paths.map(file => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')).filter(file => textBefore(path.resolve(root, file)) !== undefined);
		if (files.length === 0) {
			return undefined;
		}
		await captureQualityBaseline({ ...context, baseline, readFile: file => textBefore(path.resolve(root, file)) }, files);
		const report = await checkQuality({ ...context, baseline }, { paths: files, mode: 'regressions', record: 'never', limit: 50, unmeasured: 'none' });
		const findings = report.findings.filter(finding => finding.severity === 'high' && (finding.before === undefined || finding.value >= finding.before * CLEAR_GROWTH));
		return findings.length === 0 ? undefined : `${formatQuality({ ...report, findings: findings.slice(0, 6), omitted: Math.max(0, findings.length - 6) }, 'the files you changed')}\nYour change made these worse. Fix them when it is quick and safe, then finish.`;
	}
	const report = await checkQuality(context, { paths: [...paths], mode: 'regressions', record: 'never', limit: 6, unmeasured: 'high' });
	if (report.findings.length === 0) {
		return undefined;
	}
	const unmeasured = report.filesCompared < report.filesMeasured ? 'A file without an earlier measurement lists everything far over a limit, including older code. ' : '';
	return `${formatQuality(report, 'the files you changed')}\n${unmeasured}Fix only what your change made worse. Do not refactor older code; mention it in your summary if it matters. Then finish.`;
}

const SYNTHETIC_DIFF_CAP = 90_000;

/** Without a real diff, the review sees the changed files whole, each marked as added. The server cuts what is too long. */
async function syntheticDiff(files: readonly FinishGateFileRef[]): Promise<string | undefined> {
	const parts: string[] = [];
	let size = 0;
	for (const file of files.slice(0, 40)) {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(file.uri));
			const text = new TextDecoder().decode(bytes);
			const body = text.split('\n').map(line => `+${line}`).join('\n');
			parts.push(`--- /dev/null\n+++ b/${file.path}\n${body}`);
			size += body.length;
			if (size > SYNTHETIC_DIFF_CAP) {
				break;
			}
		} catch {
			continue;
		}
	}
	return parts.length > 0 ? parts.join('\n') : undefined;
}

interface PreparedFinishGate {
	requestSeen?: boolean;
	modeName?: string;
	prompt?: string;
	touchedFiles?: FinishGateFile[];
	diagnostics?: FinishGateDiagnostic[];
	goal?: Goal;
	goalFiles?: GoalFileFact[];
}

/**
 * Same workspace rule as `resolveInWorkspace` in teenva-agent/src/tools.ts.
 * Inlined so this gate does not pull the tool dispatcher into the extension.
 */
function resolveInWorkspace(root: string, inputPath: string): string | { error: string } {
	const resolved = path.resolve(root, inputPath);
	const relative = path.relative(root, resolved);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return { error: `path is outside the workspace: ${inputPath}` };
	}
	return resolved;
}

function isMissing(error: unknown): boolean {
	return error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
}

function unmetGoalMessages(goal: Goal, files: readonly GoalFileFact[]): string[] {
	if (goal.checks.length === 0) {
		return ['the goal has no evidence checks'];
	}
	const unmet: string[] = [];
	for (const check of goal.checks) {
		const fact = files.find(file => file.id === check.id);
		if (!fact) {
			unmet.push(`${check.id}: ${check.path} is missing`);
			continue;
		}
		if (fact.resolveError) {
			unmet.push(`${check.id}: ${fact.resolveError}`);
			continue;
		}
		if (!fact.exists) {
			unmet.push(`${check.id}: ${check.path} is missing`);
			continue;
		}
		if (fact.readError) {
			unmet.push(`${check.id}: ${fact.readError}`);
			continue;
		}
		if (check.contains && !fact.content?.includes(check.contains)) {
			unmet.push(`${check.id}: ${check.path} does not contain ${JSON.stringify(check.contains)}`);
		}
	}
	return unmet;
}

/**
 * Pure decision. Matches the Teenva finish order: dirty diagnostics, then a
 * leftover `TEENVA_DEBUG` marker in debug mode, then a failing `/goal` check.
 * A disabled Copilot loop refuses nothing.
 */
export function finishGateDecision(input: PreparedFinishGate): FinishGateDecision {
	if (!useCopilotAgentLoop()) {
		return { unreachable: [] };
	}
	const unreachable: string[] = [];
	if (input.diagnostics === undefined) {
		unreachable.push('diagnostics check: workspace diagnostics for files touched in this turn were not available to task_complete');
	} else if (input.diagnostics.length > 0) {
		const first = input.diagnostics[0];
		return {
			refusal: `task_complete blocked: ${input.diagnostics.length} diagnostic(s). First: ${first.path}: ${first.message}`,
			unreachable,
		};
	}

	if (!input.requestSeen) {
		unreachable.push('TEENVA_DEBUG check: chat mode was not available to task_complete');
	} else if (agentModeFromChatMode(input.modeName) === 'debug') {
		if (input.touchedFiles === undefined) {
			unreachable.push('TEENVA_DEBUG check: the files touched in this turn were not available to task_complete');
		} else {
			for (const file of input.touchedFiles) {
				if (file.readError) {
					unreachable.push(`TEENVA_DEBUG check: could not read ${file.path}`);
					continue;
				}
				if (file.content?.includes('TEENVA_DEBUG')) {
					return {
						refusal: `task_complete blocked: ${file.path} still contains TEENVA_DEBUG. Remove the temporary log first.`,
						unreachable,
					};
				}
			}
		}
	}

	if (input.prompt === undefined) {
		unreachable.push('goal check: the user prompt was not available to task_complete');
	} else if (input.goal) {
		const unmet = unmetGoalMessages(input.goal, input.goalFiles ?? []);
		if (unmet.length > 0) {
			return {
				refusal: `task_complete blocked: the goal is still active. Unmet: ${unmet.join('; ')}`,
				unreachable,
			};
		}
	}

	return { unreachable };
}

async function readTouchedFiles(files: readonly FinishGateFileRef[] | undefined): Promise<FinishGateFile[] | undefined> {
	if (!files) {
		return undefined;
	}
	const read: FinishGateFile[] = [];
	for (const file of files) {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(file.uri));
			read.push({ path: file.path, content: new TextDecoder().decode(bytes) });
		} catch (error) {
			if (isMissing(error)) {
				read.push({ path: file.path, content: '' });
			} else {
				read.push({ path: file.path, readError: true });
			}
		}
	}
	return read;
}

async function readGoalFiles(goal: Goal): Promise<GoalFileFact[]> {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const facts: GoalFileFact[] = [];
	for (const check of goal.checks) {
		if (!root) {
			facts.push({ id: check.id, path: check.path, resolveError: 'no workspace folder is open', exists: false });
			continue;
		}
		const resolved = resolveInWorkspace(root, check.path);
		if (typeof resolved !== 'string') {
			facts.push({ id: check.id, path: check.path, resolveError: resolved.error, exists: false });
			continue;
		}
		const uri = vscode.Uri.file(resolved);
		try {
			await vscode.workspace.fs.stat(uri);
		} catch (error) {
			if (isMissing(error)) {
				facts.push({ id: check.id, path: check.path, exists: false });
			} else {
				facts.push({ id: check.id, path: check.path, exists: false, resolveError: `could not read ${check.path}` });
			}
			continue;
		}
		if (!check.contains) {
			facts.push({ id: check.id, path: check.path, exists: true });
			continue;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			facts.push({ id: check.id, path: check.path, exists: true, content: new TextDecoder().decode(bytes) });
		} catch {
			facts.push({ id: check.id, path: check.path, exists: true, readError: `could not read ${check.path}` });
		}
	}
	return facts;
}

/**
 * The finish gate plus the knowledge checklist. The checklist never changes the decision: with a refusal it is appended to
 * the refusal text (the model reads that anyway) and the next `task_complete` is exactly as before. A finish that goes
 * through only gets the problems the edits brought in, as `advice`. A failing checklist is dropped.
 */
export async function taskCompleteGate(input: TaskCompleteGateInput): Promise<FinishGateDecision> {
	const decision = await taskCompleteGateCore(input);
	if (!useCopilotAgentLoop() || teenvaKnowledgeInjection() !== 'on') {
		return decision;
	}
	try {
		const advice = knowledgeFinishAdvice({
			refused: decision.refusal !== undefined,
			key: turnKey(input),
			prompt: input.prompt,
			changedFiles: input.touchedFiles?.map(file => file.path),
			sessionId: input.sessionId,
			root: input.workspaceRoot ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
		});
		if (!advice) {
			return decision;
		}
		return decision.refusal ? { ...decision, refusal: `${decision.refusal}\n\n${advice}` } : { ...decision, advice };
	} catch {
		return decision;
	}
}

/** Applies `useCopilotAgentLoop()`, then the pure finish decision, then the one-time requirements and review nudges. */
async function taskCompleteGateCore(input: TaskCompleteGateInput): Promise<FinishGateDecision> {
	if (!useCopilotAgentLoop()) {
		return { unreachable: [] };
	}
	const goal = input.prompt === undefined ? undefined : goalFromPrompt(input.prompt);
	const [touchedFiles, goalFiles] = await Promise.all([
		readTouchedFiles(input.touchedFiles),
		goal ? readGoalFiles(goal) : Promise.resolve(undefined),
	]);
	const hard = finishGateDecision({
		requestSeen: input.requestSeen === true,
		modeName: input.modeName,
		prompt: input.prompt,
		touchedFiles,
		diagnostics: input.diagnostics,
		goal,
		goalFiles,
	});
	if (hard.refusal) {
		return hard;
	}
	const { currentLessonGuard } = await import('../../../../../teenva-agent/src/lesson-guard.ts');
	for (const text of input.assistantTexts ?? []) {
		currentLessonGuard().noteAssistant(text);
	}
	currentLessonGuard().setRequest(input.prompt ?? '');
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const scanned = root ? await readWorkspaceFiles(root).catch(() => []) : [];
	currentLessonGuard().setTree(
		scanned.length > 0
			? scanned.map(file => ({ path: file.path, text: file.content ?? '' }))
			: (touchedFiles ?? []).map(file => ({ path: file.path, text: file.content ?? '' })),
	);
	const lessonFinish = await currentLessonGuard().finish(undefined, (input.touchedFiles ?? []).map(file => file.path).join('\n'), input.prompt ?? '');
	if (lessonFinish.refusal) {
		return { refusal: `task_complete blocked: ${lessonFinish.refusal}`, unreachable: hard.unreachable };
	}
	// An active /goal ticks its own requirements off. A turn that changed no files has nothing to review.
	if (goal) {
		return hard;
	}
	const stale = await staleRenameCheck(input);
	if (stale.refusal) {
		return { refusal: `task_complete blocked once: ${stale.refusal}`, unreachable: hard.unreachable };
	}
	const todos = openTodosCheck(input);
	if (todos.refusal) {
		return { refusal: `task_complete blocked once: ${todos.refusal}`, unreachable: hard.unreachable };
	}
	const unreachable = [...hard.unreachable, ...(stale.warning ? [stale.warning] : []), ...(todos.warning ? [todos.warning] : [])];
	try {
		const nudge = await finishGateSoftChecks(input);
		if (nudge) {
			return { refusal: `task_complete blocked once: ${nudge}`, unreachable };
		}
	} catch {
		// A nudge is advice. A failure here never stops the model from finishing.
	}
	return { ...hard, unreachable };
}

const MAX_LISTED_ERRORS = 5;

/**
 * The same checks for a turn that stops without `task_complete` (Agent mode). Returns the text for the next user
 * message, or undefined when the turn may end. The caller limits how often this can happen.
 */
export async function agentStopNudge(input: TaskCompleteGateInput, backend?: FinishReviewBackend, independent?: IndependentReview): Promise<string | undefined> {
	if (!useCopilotAgentLoop() || !input.touchedFiles?.length) {
		return undefined;
	}
	const errors = input.diagnostics ?? [];
	if (errors.length > 0) {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const shown = errors.slice(0, MAX_LISTED_ERRORS).map(error => `- ${root && error.path.startsWith(root + path.sep) ? path.relative(root, error.path) : error.path}: ${error.message}`);
		if (errors.length > MAX_LISTED_ERRORS) {
			shown.push(`- and ${errors.length - MAX_LISTED_ERRORS} more`);
		}
		return `Before you finish: the files you changed have ${errors.length === 1 ? 'an error that was' : `${errors.length} errors that were`} not reported before your edit:\n${shown.join('\n')}\nFix what your change caused, then check again. If an error was there before and has nothing to do with your change, leave it and say so in your answer.`;
	}
	// An active /goal has its own checks.
	if (input.prompt !== undefined && goalFromPrompt(input.prompt)) {
		return undefined;
	}
	const reason = (await staleRenameCheck(input)).refusal ?? openTodosCheck(input).refusal ?? await finishGateSoftChecks(input, backend, independent);
	return reason && (/^before you finish/i.test(reason) ? reason : `Before you finish: ${reason}`);
}

function asGateInput(value: unknown): TaskCompleteGateInput {
	if (!value || typeof value !== 'object') {
		return {};
	}
	const record = value as Record<string, unknown>;
	const input: TaskCompleteGateInput = {};
	if (record.requestSeen === true) {
		input.requestSeen = true;
	}
	if (typeof record.modeName === 'string') {
		input.modeName = record.modeName;
	}
	if (typeof record.prompt === 'string') {
		input.prompt = record.prompt;
	}
	if (typeof record.requestId === 'string') {
		input.requestId = record.requestId;
	}
	if (typeof record.sessionId === 'string') {
		input.sessionId = record.sessionId;
	}
	if (typeof record.workspaceRoot === 'string') {
		input.workspaceRoot = record.workspaceRoot;
	}
	if (typeof record.summary === 'string') {
		input.summary = record.summary;
	}
	if (typeof record.diff === 'string') {
		input.diff = record.diff;
	}
	if (typeof record.changedLines === 'number' && Number.isFinite(record.changedLines)) {
		input.changedLines = record.changedLines;
	}
	if (Array.isArray(record.renames)) {
		input.renames = record.renames.flatMap(item => {
			const rename = item as { from?: unknown; to?: unknown; paths?: unknown };
			return rename && typeof rename.from === 'string' && typeof rename.to === 'string'
				? [{ from: rename.from, to: rename.to, paths: Array.isArray(rename.paths) ? rename.paths.filter((value): value is string => typeof value === 'string') : undefined }]
				: [];
		});
	}
	if (Array.isArray(record.assistantTexts)) {
		input.assistantTexts = record.assistantTexts.filter((item): item is string => typeof item === 'string');
	}
	if (Array.isArray(record.todos)) {
		input.todos = record.todos.flatMap(item => {
			const todo = item as { content?: unknown; status?: unknown };
			return todo && typeof todo.content === 'string' ? [{ content: todo.content, status: typeof todo.status === 'string' ? todo.status : 'pending' }] : [];
		});
	}
	if (Array.isArray(record.touchedFiles)) {
		const touchedFiles: FinishGateFileRef[] = [];
		for (const item of record.touchedFiles) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const file = item as { uri?: unknown; path?: unknown };
			if (typeof file.uri === 'string' && typeof file.path === 'string') {
				touchedFiles.push({ uri: file.uri, path: file.path });
			}
		}
		input.touchedFiles = touchedFiles;
	}
	if (Array.isArray(record.diagnostics)) {
		const diagnostics: FinishGateDiagnostic[] = [];
		for (const item of record.diagnostics) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const diagnostic = item as { path?: unknown; message?: unknown };
			if (typeof diagnostic.path === 'string' && typeof diagnostic.message === 'string') {
				diagnostics.push({ path: diagnostic.path, message: diagnostic.message });
			}
		}
		input.diagnostics = diagnostics;
	}
	return input;
}

let registered = false;

export function registerTaskCompleteGate(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.commands.registerCommand(TASK_COMPLETE_GATE_COMMAND, (input: unknown) => taskCompleteGate(asGateInput(input)));
}

registerTaskCompleteGate();
