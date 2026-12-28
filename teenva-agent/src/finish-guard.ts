import { requirementsNudge, type RequirementsInput } from './requirements-check.ts';
import { needsReview, reviewNudge, type FinishReviewBackend } from './finish-review.ts';
import { isTestPath } from './test-tool.ts';
import { openTodosNudge, openTodosWarning } from './todo-check.ts';
import type { VerificationOptions, VerificationTracker } from './verification.ts';

/**
 * Everything the agent must satisfy before it may finish, in one place, so the standalone runtime and the
 * editor's `task_complete` gate give the same answers. Each kind of nudge fires at most once per turn, so a model
 * that ignores it can still finish on its next attempt and nothing can loop.
 */

export interface FinishGuardOptions {
	/** Ask the model to check its edits before it stops. Default true. */
	verify?: boolean;
	/** Ask for a requirements checklist and a final answer that maps to it. Default true. */
	requirements?: boolean;
	/** Ask for one review pass on a large change. Default true. */
	review?: boolean;
	/** Point out functions, classes and files the edit pushed far over a size or complexity limit. Default true. */
	quality?: boolean;
	/** Ask once to close or explain todos that are still open. Default true. */
	openTodos?: boolean;
}

/** Switches for the standalone runtime. Each gate is on unless set to false. */
export interface RuntimeGuardOptions extends VerificationOptions, FinishGuardOptions {
	/** Validate present_plan before it ends the run. */
	planQuality?: boolean;
	/** Backend for the L1 second-opinion review. Without it the L0 checklist nudge is used. */
	reviewBackend?: FinishReviewBackend;
	/** Review checklist text for the L0 nudge. */
	reviewChecklist?: string;
	/**
	 * Run the `review` subagent on the diff at finish when more than this many code files changed (6.12.F3).
	 * Default 3, 0 turns it off. `TEENVA_AUTO_REVIEW_FILES` sets the default. Off when `review` is false.
	 */
	autoReviewFiles?: number;
	/** Short notes: reproduce a reported bug first, name the cause of a failed check, stop going in circles. Default true. */
	workHabits?: boolean;
}

export interface FinishCheckInput {
	/** The user's request for this turn. */
	prompt?: string;
	/** Files changed this turn. Used for the requirements and review thresholds. */
	changedFiles: number;
	changedLines?: number;
	changedPaths?: string[];
	assistantTexts?: readonly string[];
	todos?: RequirementsInput['todos'];
	finalText?: string;
	/** Produces a unified diff of the turn on demand, so it is built only when a review is due. */
	diff?: () => Promise<string | undefined>;
	/** Static quality findings for the changed files as nudge text, or undefined when there are none. */
	quality?: () => Promise<string | undefined>;
	backend?: FinishReviewBackend;
	checklist?: string;
}

export class FinishGuard {
	private requirementsAsked = false;
	private reviewAsked = false;
	private qualityAsked = false;
	private todosAsked = false;
	private readonly options: Required<FinishGuardOptions>;

	constructor(options: FinishGuardOptions = {}) {
		this.options = { verify: options.verify !== false, requirements: options.requirements !== false, review: options.review !== false, quality: options.quality !== false, openTodos: options.openTodos !== false };
	}

	get asked(): { requirements: boolean; review: boolean; quality: boolean; openTodos: boolean } {
		return { requirements: this.requirementsAsked, review: this.reviewAsked, quality: this.qualityAsked, openTodos: this.todosAsked };
	}

	/** The requirements nudge, once. */
	requirements(input: FinishCheckInput): string | undefined {
		if (!this.options.requirements || this.requirementsAsked) {
			return undefined;
		}
		const nudge = requirementsNudge({
			prompt: input.prompt,
			changedFiles: input.changedFiles,
			assistantTexts: input.assistantTexts,
			todos: input.todos,
			finalText: input.finalText,
		});
		if (nudge) {
			this.requirementsAsked = true;
		}
		return nudge;
	}

	/** The open-todos nudge, once. Later calls return nothing, and `openTodosNote` carries the leftovers instead. */
	openTodos(input: Pick<FinishCheckInput, 'todos'>): string | undefined {
		if (!this.options.openTodos || this.todosAsked) {
			return undefined;
		}
		const nudge = openTodosNudge(input.todos);
		if (nudge) {
			this.todosAsked = true;
		}
		return nudge;
	}

	/** After the nudge was shown, the note for a finish that left todos open anyway. */
	openTodosNote(input: Pick<FinishCheckInput, 'todos'>): string | undefined {
		return this.options.openTodos && this.todosAsked ? openTodosWarning(input.todos) : undefined;
	}

	/** Another review already covered this change, so the model is not asked to review it again. */
	markReviewed(): void {
		this.reviewAsked = true;
	}

	/** The review nudge, once. A failing diff source or backend never blocks the finish. */
	async review(input: FinishCheckInput): Promise<string | undefined> {
		if (!this.options.review || this.reviewAsked) {
			return undefined;
		}
		// Tests that come with a fix do not make it a large change.
		const files = input.changedPaths ? input.changedPaths.filter(file => !isTestPath(file)).length : input.changedFiles;
		const stats = { files, changedLines: input.changedLines };
		if (!needsReview(stats)) {
			return undefined;
		}
		let diff: string | undefined;
		try {
			diff = await input.diff?.();
		} catch {
			diff = undefined;
		}
		const nudge = await reviewNudge({
			...stats,
			diff,
			intent: input.prompt,
			changedPaths: input.changedPaths,
			backend: input.backend,
			checklist: input.checklist,
		}).catch(() => undefined);
		if (nudge) {
			this.reviewAsked = true;
		}
		return nudge;
	}

	/** The static quality nudge, once. A failing check never blocks the finish. */
	async quality(input: FinishCheckInput): Promise<string | undefined> {
		if (!this.options.quality || this.qualityAsked || !input.quality) {
			return undefined;
		}
		let nudge: string | undefined;
		try {
			nudge = await input.quality();
		} catch {
			nudge = undefined;
		}
		if (nudge) {
			this.qualityAsked = true;
		}
		return nudge;
	}

	/**
	 * The next thing to tell the model before it finishes: verify, then requirements, then open todos, then review, then quality. The
	 * tracker owns the verify nudge and its own cap. Undefined means the model may finish.
	 */
	async next(tracker: VerificationTracker, canCheck: boolean, input: FinishCheckInput): Promise<string | undefined> {
		const verify = this.options.verify ? tracker.stopNudge(canCheck) : undefined;
		if (verify) {
			return verify;
		}
		return this.requirements(input) ?? this.openTodos(input) ?? await this.review(input) ?? await this.quality(input);
	}
}

/** Without this the last message is about the check, and the user never gets one answer about their own request. */
export const FINAL_ANSWER_NOTE = 'The user cannot see this note, so do not answer it. Your next closing message replaces the earlier one and is the only one they read: say what you did for their original request, where, and how it was checked. If this check changed something or left something open that matters to them, add it in one sentence.';

export function withFinalAnswer<T extends string | undefined>(nudge: T): T {
	return (nudge ? `${nudge}\n\n${FINAL_ANSWER_NOTE}` : nudge) as T;
}
