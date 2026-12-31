/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BackendBoost } from '../../../../../teenva-agent/src/backend-boost.ts';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import {
	analyzeRequirements,
	getPlan,
	lookupErrorSignature,
	projectOverview,
	reportErrorFix,
	savePlan,
	type PlanStep,
	type ProjectOverview,
	type RequirementsAnalysis,
	type StoredPlan,
} from '../../../../../teenva-agent/src/coding-intel-client.ts';
import { redactSecrets } from '../../../../../teenva-agent/src/secrets.ts';
import { CHECK_TOOL_NAMES, canonicalToolName } from '../../../../../teenva-agent/src/verification.ts';
import { writtenPaths } from '../../../../../teenva-agent/src/workspace-boundary.ts';
import { planFilePath } from '../../../../../teenva-agent/src/workspace-state.ts';
import { PreRetrievalCache } from './preRetrieval';

/**
 * The editor half of the backend coding-intelligence boosts, free of `vscode` so it can be unit tested.
 * Every flow takes a `BackendBoost` (or a getter for it). `undefined` from the backend, a missing account, the
 * `teenva.agent.backendBoost` switch or a timeout all mean the same thing: use the local path, say nothing.
 * `teenvaBackend.ts` holds the editor-bound glue and the singleton.
 */

/** Bounded wait: the value, or `undefined` once `ms` has passed. The work keeps running. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<undefined>(resolve => {
		timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
		(timer as { unref?: () => void }).unref?.();
	});
	try {
		return await Promise.race([work, limit]);
	} catch {
		return undefined;
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

function oneLine(text: string, max: number): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat;
}

function strings(value: unknown, max: number, itemMax: number): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value
		.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
		.slice(0, max)
		.map(item => oneLine(item, itemMax));
}

// ---------------------------------------------------------------------------------------------
// 4.1.B1 requirements pre-pass
// ---------------------------------------------------------------------------------------------

/** The longest the first model call waits for the server's requirements. Slower: skipped, silently. */
export const REQUIREMENTS_TIMEOUT_MS = 6_000;
export const REQUIREMENTS_BLOCK_CAP = 1_200;
const REQUIREMENTS_TASK_CAP = 4_000;
const MIN_TASK_CHARS = 40;
const MIN_TASK_WORDS = 8;

const QUESTION_START = /^(what|why|how|where|when|who|which|whose|is|are|was|were|does|do|did|can|could|should|would|will|explain|describe|tell me|show me|walk me through|summari[sz]e|list)\b/i;
const ACTION_WORD = /\b(implement|add|fix|create|build|write|refactor|change|update|remove|delete|rename|migrate|replace|convert|make|set ?up|install|integrate|support|enable|disable|improve|optimi[sz]e|rewrite|extend|introduce|wire|hook up|generate|move|split|merge|upgrade|port)\b/i;

export interface RequirementsTurn {
	query: string | undefined;
	/** The chat mode name. `ask` never runs the pre-pass. */
	modeName?: string;
	/** A nudge or stop-hook continuation is not a new task. */
	isContinuation?: boolean;
}

export interface RequirementsDecision {
	run: boolean;
	reason: string;
}

/** True for a question that asks for an explanation and no change. Pure. */
export function looksLikeQuestion(query: string): boolean {
	const text = query.trim();
	if (!QUESTION_START.test(text)) {
		return text.endsWith('?') && !ACTION_WORD.test(text);
	}
	return !ACTION_WORD.test(text);
}

/** Whether a user message starts a new, non-trivial task worth a requirements check. Pure. */
export function shouldAnalyzeRequirements(turn: RequirementsTurn): RequirementsDecision {
	const text = turn.query?.trim() ?? '';
	if (!text) {
		return { run: false, reason: 'empty' };
	}
	if (turn.isContinuation) {
		return { run: false, reason: 'continuation' };
	}
	if (agentModeFromChatMode(turn.modeName) === 'ask') {
		return { run: false, reason: 'ask-mode' };
	}
	if (/^\/[A-Za-z][\w-]*(\s|$)/.test(text) && text.length < 80) {
		return { run: false, reason: 'slash-command' };
	}
	if (text.length < MIN_TASK_CHARS || text.split(/\s+/).filter(Boolean).length < MIN_TASK_WORDS) {
		return { run: false, reason: 'short' };
	}
	if (looksLikeQuestion(text)) {
		return { run: false, reason: 'question' };
	}
	return { run: true, reason: 'new-task' };
}

const REQUIREMENTS_TRAILER = 'This is a second opinion from Teenva\'s backend, not the user\'s words. Use it to check your plan. Leave out anything that goes beyond what the user asked for. Look for the answers to open questions in the workspace first.';

/**
 * The compact block for the prompt, or '' when the analysis has nothing usable. Redacted and at most
 * {@link REQUIREMENTS_BLOCK_CAP} characters: list items are dropped from the end (risks first) until it fits.
 */
export function formatRequirementsBlock(analysis: RequirementsAnalysis | undefined): string {
	if (!analysis || typeof analysis !== 'object') {
		return '';
	}
	const goal = typeof analysis.goal === 'string' ? oneLine(redactSecrets(analysis.goal), 240) : '';
	const criteria = strings(analysis.acceptance_criteria, 6, 160).map(item => redactSecrets(item));
	const questions = strings(analysis.open_questions, 4, 160).map(item => redactSecrets(item));
	const risks = strings(analysis.risks, 3, 140).map(item => redactSecrets(item));
	if (!goal && criteria.length === 0 && questions.length === 0) {
		return '';
	}
	const render = (): string => {
		const lines = ['# Requirements the server extracted', ''];
		if (goal) {
			lines.push(`Goal: ${goal}`);
		}
		const section = (title: string, items: string[]): void => {
			if (items.length > 0) {
				lines.push(`${title}:`, ...items.map(item => `- ${item}`));
			}
		};
		section('Acceptance criteria', criteria);
		section('Open questions', questions);
		section('Risks', risks);
		lines.push('', REQUIREMENTS_TRAILER);
		return lines.join('\n');
	};
	let text = render();
	while (text.length > REQUIREMENTS_BLOCK_CAP && (risks.length > 0 || questions.length > 1 || criteria.length > 1)) {
		if (risks.length > 0) {
			risks.pop();
		} else if (criteria.length > questions.length) {
			criteria.pop();
		} else if (questions.length > 1) {
			questions.pop();
		} else {
			criteria.pop();
		}
		text = render();
	}
	return text.length > REQUIREMENTS_BLOCK_CAP ? `${text.slice(0, REQUIREMENTS_BLOCK_CAP - 1)}…` : text;
}

/** What the server is sent for a task: redacted and bounded. */
export function requirementsTaskText(query: string): string {
	return redactSecrets(query.replace(/\r\n/g, '\n').trim()).slice(0, REQUIREMENTS_TASK_CAP);
}

/**
 * Runs `analyzeRequirements` once per task. Every prompt render of the turn asks again; the cache answers them. The
 * first render waits at most `timeoutMs`; the call keeps running, so a later round of the same turn finds the block
 * ready. A slow, failing or absent backend yields '' and no error.
 */
export class RequirementsPrePass {
	private readonly cache = new PreRetrievalCache(12, 10 * 60_000);

	async run(boost: BackendBoost, key: string, query: string, repoSummary: string | undefined, timeoutMs = REQUIREMENTS_TIMEOUT_MS, onLate?: (pending: Promise<string>) => void): Promise<string> {
		try {
			return await this.cache.get(key, async () => {
				const summary = repoSummary ? redactSecrets(repoSummary).slice(0, 800) : undefined;
				return formatRequirementsBlock(await analyzeRequirements(boost, requirementsTaskText(query), summary));
			}, timeoutMs, onLate);
		} catch {
			return '';
		}
	}
}

// ---------------------------------------------------------------------------------------------
// 4.3.B2 plan persistence and resume
// ---------------------------------------------------------------------------------------------

export const PLAN_SAVE_DEBOUNCE_MS = 2_000;
/** The longest session start waits for the backend's stored plan. The local file answers instantly either way. */
export const PLAN_RESUME_TIMEOUT_MS = 2_500;
const PLAN_STEP_CAP = 50;

export interface PlanSnapshot {
	title: string;
	steps: PlanStep[];
}

const STATUS_MAP: Record<string, PlanStep['status']> = {
	'not-started': 'pending', 'not_started': 'pending', pending: 'pending', todo: 'pending', open: 'pending',
	'in-progress': 'in_progress', 'in_progress': 'in_progress', doing: 'in_progress', active: 'in_progress',
	completed: 'done', complete: 'done', done: 'done',
	skipped: 'skipped', cancelled: 'skipped', canceled: 'skipped', leftover: 'leftover',
};

function parseArgs(args: unknown): Record<string, unknown> {
	if (typeof args === 'string') {
		try {
			const parsed = JSON.parse(args) as unknown;
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}
	return args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
}

/** The plan a todo-list or plan tool call describes, or undefined for any other call. Pure. */
export function planFromToolCall(toolName: string, args: unknown): PlanSnapshot | undefined {
	const name = canonicalToolName(toolName);
	const input = parseArgs(args);
	let steps: PlanStep[] = [];
	if (name === 'manage_todo_list' || name === 'todo' || name === 'todo_write' || name === 'TodoWrite' || name === 'update_plan') {
		const list = Array.isArray(input.todoList) ? input.todoList : Array.isArray(input.todos) ? input.todos : Array.isArray(input.plan) ? input.plan : [];
		list.forEach((raw, index) => {
			const item = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
			const text = [item.title, item.content, item.step, item.text].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
			if (!text) {
				return;
			}
			const status = STATUS_MAP[String(item.status ?? 'pending').toLowerCase()] ?? 'pending';
			const id = typeof item.id === 'string' || typeof item.id === 'number' ? String(item.id) : String(index + 1);
			steps.push({ id: id.slice(0, 40), text: oneLine(text, 300), status });
		});
	} else if (name === 'present_plan' && typeof input.plan === 'string') {
		const lines = input.plan.split('\n').map(line => line.match(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/)?.[1]).filter((line): line is string => !!line);
		steps = lines.map((text, index) => ({ id: String(index + 1), text: oneLine(text, 300), status: 'pending' as const }));
	} else {
		return undefined;
	}
	if (steps.length === 0) {
		return undefined;
	}
	steps = steps.slice(0, PLAN_STEP_CAP);
	return { title: oneLine(`Plan: ${steps[0].text}`, 100), steps };
}

export function openSteps(plan: { steps: readonly PlanStep[] }): PlanStep[] {
	return plan.steps.filter(step => step.status === 'pending' || step.status === 'in_progress');
}

/** After a finished turn, open steps become leftover so resume does not offer them. */
export async function markPlanLeftover(root: string): Promise<void> {
	const plan = await readLocalPlan(root);
	if (!plan) {
		return;
	}
	const steps = plan.steps.map(step => step.status === 'pending' || step.status === 'in_progress' ? { ...step, status: 'leftover' as const } : step);
	if (steps.every((step, index) => step.status === plan.steps[index].status)) {
		return;
	}
	await writeLocalPlan(root, { title: plan.title, steps }, plan.plan_id, Date.now());
}

function redactedPlan(plan: PlanSnapshot): PlanSnapshot {
	return {
		title: oneLine(redactSecrets(plan.title), 120),
		steps: plan.steps.slice(0, PLAN_STEP_CAP).map(step => ({
			...step,
			text: oneLine(redactSecrets(step.text), 300),
			...(step.verify ? { verify: oneLine(redactSecrets(step.verify), 200) } : {}),
		})),
	};
}

interface LocalPlanFile extends PlanSnapshot {
	version: 1;
	plan_id?: string;
	/** Epoch milliseconds. */
	updated_at: number;
}

export async function readLocalPlan(root: string): Promise<(PlanSnapshot & { plan_id?: string; updatedAt: number }) | undefined> {
	try {
		const parsed = JSON.parse(await readFile(planFilePath(root), 'utf8')) as Partial<LocalPlanFile>;
		if (!parsed || !Array.isArray(parsed.steps) || typeof parsed.title !== 'string') {
			return undefined;
		}
		const steps = parsed.steps.filter(step => step && typeof step.text === 'string' && typeof step.status === 'string');
		return { title: parsed.title, steps, plan_id: typeof parsed.plan_id === 'string' ? parsed.plan_id : undefined, updatedAt: Number(parsed.updated_at) || 0 };
	} catch {
		return undefined;
	}
}

async function writeLocalPlan(root: string, plan: PlanSnapshot, planId: string | undefined, now: number): Promise<void> {
	const file = planFilePath(root);
	const body: LocalPlanFile = { version: 1, ...(planId ? { plan_id: planId } : {}), title: plan.title, steps: plan.steps, updated_at: now };
	try {
		await mkdir(path.dirname(file), { recursive: true });
		const temp = `${file}.${process.pid}.tmp`;
		await writeFile(temp, JSON.stringify(body, null, 2), 'utf8');
		await rename(temp, file);
	} catch {
		// A read-only workspace just loses offline resume.
	}
}

/** Epoch milliseconds from a backend timestamp that may be in seconds. */
function toMillis(value: number | undefined): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return 0;
	}
	return value < 1e12 ? Math.round(value * 1000) : value;
}

export interface PlanSyncOptions {
	boost: () => BackendBoost;
	debounceMs?: number;
	now?: () => number;
}

interface PendingPlan {
	repoId: string;
	plan: PlanSnapshot;
	timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Saves the agent's todo list. Each change restarts a short timer; when it fires the plan goes to
 * the workspace plan file (always, so resume works offline) and, when the backend is available, to `savePlan`. Best
 * effort: nothing here throws or blocks a tool result.
 */
export class PlanSync {
	private readonly pending = new Map<string, PendingPlan>();
	private readonly lastSaved = new Map<string, string>();
	private readonly planIds = new Map<string, string>();
	private readonly options: PlanSyncOptions;

	constructor(options: PlanSyncOptions) {
		this.options = options;
	}

	/** Remember a plan the session resumed, so later saves are revisions of it. */
	adopt(root: string, planId: string | undefined): void {
		if (planId) {
			this.planIds.set(root, planId);
		}
	}

	note(root: string, repoId: string, plan: PlanSnapshot): void {
		const existing = this.pending.get(root);
		if (existing?.timer) {
			clearTimeout(existing.timer);
		}
		const timer = setTimeout(() => {
			void this.flush(root);
		}, this.options.debounceMs ?? PLAN_SAVE_DEBOUNCE_MS);
		(timer as { unref?: () => void }).unref?.();
		this.pending.set(root, { repoId, plan, timer });
	}

	async flush(root?: string): Promise<void> {
		const roots = root ? [root] : [...this.pending.keys()];
		for (const key of roots) {
			const entry = this.pending.get(key);
			if (!entry) {
				continue;
			}
			this.pending.delete(key);
			if (entry.timer) {
				clearTimeout(entry.timer);
			}
			try {
				await this.save(key, entry);
			} catch {
				// Best effort.
			}
		}
	}

	private async save(root: string, entry: PendingPlan): Promise<void> {
		const plan = redactedPlan(entry.plan);
		const signature = JSON.stringify(plan);
		if (this.lastSaved.get(root) === signature) {
			return;
		}
		this.lastSaved.set(root, signature);
		const now = (this.options.now ?? Date.now)();
		await writeLocalPlan(root, plan, this.planIds.get(root), now);
		const saved = await savePlan(this.options.boost(), entry.repoId, { plan_id: this.planIds.get(root), title: plan.title, steps: plan.steps });
		if (saved?.plan_id && this.planIds.get(root) !== saved.plan_id) {
			this.planIds.set(root, saved.plan_id);
			await writeLocalPlan(root, plan, saved.plan_id, now);
		}
	}
}

export interface ResumePlan extends PlanSnapshot {
	plan_id?: string;
	updatedAt: number;
}

/**
 * The newest saved plan that still has open steps: the backend's (when signed in and the setting is on, waiting at
 * most `timeoutMs`) or the local plan file. Undefined when there is nothing to resume.
 */
export async function loadResumePlan(root: string, repoId: string, boost: BackendBoost, timeoutMs = PLAN_RESUME_TIMEOUT_MS, query?: string): Promise<ResumePlan | undefined> {
	const [local, remote] = await Promise.all([
		readLocalPlan(root),
		withTimeout(getPlan(boost, repoId), timeoutMs).catch(() => undefined),
	]);
	const resume = /\b(?:continue|resume|carry on|finish (?:the )?(?:leftover|open|remaining))\b/i.test(query ?? '');
	const openOrLeftover = (plan: { steps: readonly PlanStep[] }) => resume
		? plan.steps.filter(step => step.status === 'pending' || step.status === 'in_progress' || step.status === 'leftover')
		: openSteps(plan);
	const candidates: ResumePlan[] = [];
	if (local && openOrLeftover(local).length > 0) {
		candidates.push(local);
	}
	const stored: StoredPlan | null | undefined = remote?.plan;
	if (stored && Array.isArray(stored.steps) && openOrLeftover(stored).length > 0) {
		candidates.push({ title: stored.title, steps: stored.steps, plan_id: stored.plan_id, updatedAt: toMillis(stored.updated_at) });
	}
	candidates.sort((a, b) => b.updatedAt - a.updatedAt);
	const chosen = candidates[0];
	if (!chosen || !resume) {
		return chosen;
	}
	return { ...chosen, steps: chosen.steps.map(step => step.status === 'leftover' ? { ...step, status: 'pending' } : step) };
}

const STATUS_LABEL: Record<PlanStep['status'], string> = { pending: 'pending', in_progress: 'in progress', done: 'done', skipped: 'skipped', leftover: 'leftover' };
const RESUME_BLOCK_CAP = 1_400;

/** The "Unfinished plan from a previous session" block. Empty when no step is open. */
export function formatResumeBlock(plan: ResumePlan | undefined): string {
	if (!plan || openSteps(plan).length === 0) {
		return '';
	}
	const header = ['# Unfinished plan from a previous session', '', `${oneLine(redactSecrets(plan.title), 100)}:`];
	const trailer = ['', 'Resume this plan only if the user\'s latest message asks to continue it. If it is unclear whether they mean this plan, confirm with the user first. If the message is about something else, ignore this plan.'];
	const lines: string[] = [];
	let used = header.join('\n').length + trailer.join('\n').length + 20;
	let omitted = 0;
	for (const step of plan.steps.slice(0, PLAN_STEP_CAP)) {
		const line = `- [${STATUS_LABEL[step.status] ?? step.status}] ${oneLine(redactSecrets(step.text), 140)}`;
		if (used + line.length + 1 > RESUME_BLOCK_CAP) {
			omitted++;
			continue;
		}
		used += line.length + 1;
		lines.push(line);
	}
	if (omitted > 0) {
		lines.push(`- … and ${omitted} more`);
	}
	return [...header, ...lines, ...trailer].join('\n');
}

// ---------------------------------------------------------------------------------------------
// 4.2.B2 project overview
// ---------------------------------------------------------------------------------------------

export const OVERVIEW_TTL_MS = 60 * 60_000;
/** A failed or empty answer is not asked again for this long. */
export const OVERVIEW_RETRY_MS = 5 * 60_000;
/** How long a context build waits for the first overview. The fetch keeps running after that. */
export const OVERVIEW_WAIT_MS = 1_500;

export interface OverviewNotesOptions {
	/** The local import graph already produced an Architecture section. */
	hasGraph: boolean;
	/** The graph already carries a prose summary (from the backend's architecture summary). */
	hasSummary: boolean;
}

/** Short architecture notes from the overview, filling only what the local graph lacks. Pure. */
export function overviewNotes(overview: ProjectOverview | undefined, options: OverviewNotesOptions): string[] {
	if (!overview || overview.exists === false) {
		return [];
	}
	const notes: string[] = [];
	const stack = strings(overview.stack, 12, 40);
	if (stack.length > 0) {
		notes.push(`Stack (from the Teenva backend): ${stack.join(', ')}`);
	}
	if (!options.hasSummary && typeof overview.summary === 'string' && overview.summary.trim()) {
		notes.push(`Summary (from the Teenva backend): ${oneLine(redactSecrets(overview.summary), 600)}`);
	}
	if (!options.hasGraph) {
		const entrypoints = strings(overview.entrypoints, 8, 80);
		if (entrypoints.length > 0) {
			notes.push(`Entrypoints: ${entrypoints.join(', ')}`);
		}
		const modules = Array.isArray(overview.modules)
			? overview.modules.filter(module => module && typeof module.name === 'string').slice(0, 8).map(module => `${module.name}/ (${Number(module.file_count) || 0} files)`)
			: [];
		if (modules.length > 0) {
			notes.push(`Modules: ${modules.join(', ')}`);
		}
	}
	return notes;
}

interface OverviewEntry {
	overview: ProjectOverview | undefined;
	at: number;
	ttlMs: number;
}

/** One `projectOverview` fetch per workspace per hour. Concurrent callers share the same request. */
export class OverviewCache {
	private readonly entries = new Map<string, OverviewEntry>();
	private readonly inflight = new Map<string, Promise<ProjectOverview | undefined>>();
	private readonly now: () => number;

	constructor(now: () => number = Date.now) {
		this.now = now;
	}

	peek(root: string): { overview: ProjectOverview | undefined } | undefined {
		const entry = this.entries.get(root);
		return entry && this.now() - entry.at < entry.ttlMs ? { overview: entry.overview } : undefined;
	}

	/** The cached overview, or one fetched within `waitMs`. `onLate` runs when a fetch that outlived the wait lands. */
	async get(boost: BackendBoost, root: string, repoId: string, waitMs = OVERVIEW_WAIT_MS, onLate?: (overview: ProjectOverview) => void): Promise<ProjectOverview | undefined> {
		const cached = this.peek(root);
		if (cached) {
			return cached.overview;
		}
		let work = this.inflight.get(root);
		if (!work) {
			work = projectOverview(boost, repoId).then(overview => {
				const usable = overview && overview.exists !== false ? overview : undefined;
				this.entries.set(root, { overview: usable, at: this.now(), ttlMs: usable ? OVERVIEW_TTL_MS : OVERVIEW_RETRY_MS });
				return usable;
			}, () => {
				this.entries.set(root, { overview: undefined, at: this.now(), ttlMs: OVERVIEW_RETRY_MS });
				return undefined;
			}).finally(() => {
				this.inflight.delete(root);
			});
			this.inflight.set(root, work);
		}
		const answered = await withTimeout(work.then(overview => ({ overview })), waitMs);
		if (answered) {
			return answered.overview;
		}
		if (onLate) {
			void work.then(overview => {
				if (overview) {
					onLate(overview);
				}
			});
		}
		return undefined;
	}

	clear(root?: string): void {
		if (root) {
			this.entries.delete(root);
		} else {
			this.entries.clear();
		}
	}
}

// ---------------------------------------------------------------------------------------------
// 4.8.B2 known fixes for recurring errors
// ---------------------------------------------------------------------------------------------

export const KNOWN_FIX_LOOKUP_MS = 2_500;
const SAMPLE_CAP = 600;
const ERROR_LINE = /\b(error|exception|failed|failure|traceback|cannot find|can't find|not found|undefined|unexpected|denied|refused|ENOENT|EADDR\w+|assert\w*)\b/i;
const FAIL_TEXT = /\bExit code:\s*[1-9]\d*|\bexit(?:ed with)? code[: ]+[1-9]\d*|\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing)\b|(?:^|\n)\s*(?:FAIL|FAILED|ERROR)\b|\berror TS\d+|\bTraceback \(most recent call last\)|\bAssertionError\b|\bSyntaxError\b|\bCannot find module\b|\bBUILD FAILED\b/i;

/** The lines of a failing result that say what went wrong, redacted and bounded. Pure. */
export function errorSample(text: string): string {
	const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
	const errors = lines.filter(line => ERROR_LINE.test(line)).slice(0, 4);
	const picked = errors.length > 0 ? errors : lines.slice(-4);
	return redactSecrets(picked.join('\n')).slice(0, SAMPLE_CAP);
}

/** A key that two failures of the same kind share even when file names, line numbers and quoted names differ. Pure. */
export function errorFingerprint(sample: string): string {
	const first = sample.split('\n').find(line => ERROR_LINE.test(line)) ?? sample.split('\n')[0] ?? '';
	return first
		.toLowerCase()
		.replace(/(?:[a-z]:)?[\w./\\@~-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|c|h|json|yml|yaml|toml|md|svelte|vue)(?:[:(]\d+(?:[:,]\d+)?\)?)?/g, '')
		.replace(/(['"`]).*?\1/g, '$1_$1')
		.replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{8,}\b/g, '#')
		.replace(/\b\d+\b/g, '#')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120);
}

export interface ToolObservation {
	name: string;
	/** The raw JSON argument string of the call. */
	arguments: string;
	/** Redacted result text. */
	text: string;
	/** The loop's own verdict (thrown error or failure text). */
	failed: boolean;
}

/** Local twin of `lookupErrorSignature`: short hint from the bundled knowledge pack. Returns one short text. */
export type LocalGuidance = (error: string) => string | undefined | Promise<string | undefined>;

/** Normalise whatever local guidance returns (text, a rule, or a list of them) into one short hint. Pure. */
export function guidanceText(value: unknown): string | undefined {
	if (!value) {
		return undefined;
	}
	if (typeof value === 'string') {
		return value.trim() || undefined;
	}
	if (Array.isArray(value)) {
		return guidanceText(value[0]);
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const title = typeof record.title === 'string' ? record.title.trim() : '';
		const body = [record.fix, record.guidance, record.text, record.hint].find((item): item is string => typeof item === 'string' && item.trim().length > 0);
		if (body) {
			return title && !body.startsWith(title) ? `${title}: ${body.trim()}` : body.trim();
		}
		return title || undefined;
	}
	return undefined;
}

export interface ErrorFixOptions {
	boost: () => BackendBoost;
	local?: () => LocalGuidance | undefined;
	lookupMs?: number;
}

interface FailureRecord {
	count: number;
	hinted: boolean;
}

interface OpenFailure {
	fingerprint: string;
	sample: string;
	command: string;
	files: Set<string>;
}

function toolInput(args: string): Record<string, unknown> {
	return parseArgs(args);
}

/**
 * Watches one session's tool results. The second failure with a similar error gets one "Known fix" hint (the
 * backend's `lookupErrorSignature`, else the local pack debugging hint), returned for the caller to append to the tool
 * result. A failure that later passes after edits is reported with `reportErrorFix`. Never throws.
 */
export class ErrorFixTracker {
	private readonly failures = new Map<string, FailureRecord>();
	private readonly open = new Map<string, OpenFailure>();
	private readonly reported = new Set<string>();
	private readonly options: ErrorFixOptions;

	constructor(options: ErrorFixOptions) {
		this.options = options;
	}

	async observe(observation: ToolObservation): Promise<string | undefined> {
		try {
			return await this.observeInner(observation);
		} catch {
			return undefined;
		}
	}

	private async observeInner(observation: ToolObservation): Promise<string | undefined> {
		const name = canonicalToolName(observation.name);
		if (!CHECK_TOOL_NAMES.has(name)) {
			if (!observation.failed && writtenPaths(name, observation.arguments).length > 0) {
				for (const entry of this.open.values()) {
					for (const file of writtenPaths(name, observation.arguments)) {
						entry.files.add(file);
					}
				}
			}
			return undefined;
		}
		const input = toolInput(observation.arguments);
		const command = typeof input.command === 'string' ? oneLine(input.command, 160) : name;
		const key = `${name}\u0000${command}`;
		const bad = this.isFailure(name, observation);
		if (!bad) {
			const entry = this.open.get(key);
			if (entry) {
				this.open.delete(key);
				if (entry.files.size > 0 && !this.reported.has(entry.fingerprint)) {
					this.reported.add(entry.fingerprint);
					this.report(entry);
				}
			}
			return undefined;
		}
		const sample = errorSample(observation.text);
		const fingerprint = errorFingerprint(sample);
		if (!fingerprint) {
			return undefined;
		}
		const record = this.failures.get(fingerprint) ?? { count: 0, hinted: false };
		record.count++;
		this.failures.set(fingerprint, record);
		const previous = this.open.get(key);
		this.open.set(key, { fingerprint, sample, command, files: previous?.fingerprint === fingerprint ? previous.files : new Set() });
		if (record.count < 2 || record.hinted) {
			return undefined;
		}
		const hint = await this.hintFor(sample, command);
		if (hint) {
			record.hinted = true;
		}
		return hint;
	}

	private isFailure(name: string, observation: ToolObservation): boolean {
		if (observation.failed) {
			return true;
		}
		if (name === 'get_errors') {
			return observation.text.trim().length > 0 && !/no errors found/i.test(observation.text);
		}
		return FAIL_TEXT.test(observation.text);
	}

	private async hintFor(sample: string, command: string): Promise<string | undefined> {
		const wait = this.options.lookupMs ?? KNOWN_FIX_LOOKUP_MS;
		const tool = command.split(/\s+/)[0]?.slice(0, 40) || 'terminal';
		const localWork = (async () => guidanceText(await this.options.local?.()?.(sample)))().catch(() => undefined);
		const [local, remote] = await Promise.all([
			withTimeout(localWork, wait),
			withTimeout(lookupErrorSignature(this.options.boost(), sample, { tool }), wait),
		]);
		const match = remote && Array.isArray(remote.matches) ? remote.matches.find(item => item && typeof item.fix === 'string' && item.fix.trim()) : undefined;
		const text = match ? `${match.title ? `${match.title}: ` : ''}${match.fix}` : local;
		if (!text) {
			return undefined;
		}
		return `Known fix${match ? ' (Teenva)' : ''}: ${oneLine(redactSecrets(text), 400)} Use it only if it matches this error.`;
	}

	private report(entry: OpenFailure): void {
		const names = [...entry.files].slice(0, 3).map(file => path.basename(file));
		const summary = redactSecrets(`Fixed by editing ${names.join(', ')}${entry.files.size > 3 ? ' and more' : ''}; \`${oneLine(entry.command, 80)}\` passes again.`);
		const boost = this.options.boost();
		void boost.has('error_signatures').then(on => on ? reportErrorFix(boost, entry.sample, summary, true) : undefined).catch(() => undefined);
	}
}
