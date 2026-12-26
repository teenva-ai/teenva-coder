import { classifyTask } from './prompt-trim.ts';
import type { VerificationTracker } from './verification.ts';

/**
 * Picks, for each model request, whether the model should think. `undefined` leaves it to the server.
 *
 * Reasoning is only switched off where the next step is routine: a small task whose last edits or checks all
 * went through. After a search or a read the next step is usually the decision what to change, so that is left alone.
 */
export type StepReasoning = 'on' | 'off' | undefined;

export interface ReasoningFlowState {
	firstRound: boolean;
	/** The request is a narrow change (`classifyTask`). */
	smallTask: boolean;
	/** The loop just pushed back because something was left to do. */
	nudged: boolean;
	/** A tool call of the last round failed or was refused. */
	toolFailed: boolean;
	/** The last test, build or type check failed and has not passed since. */
	checkFailed: boolean;
	/** The last round ran at least one tool, and every one of them was an edit or a check. */
	routineRound: boolean;
	changedFiles: number;
}

/** From this many changed files on, callers and side effects need thought before the next step. */
const MANY_FILES = 3;

export function reasoningForStep(state: ReasoningFlowState): StepReasoning {
	if (state.nudged || state.toolFailed || state.checkFailed) {
		return 'on';
	}
	if (state.firstRound) {
		return state.smallTask ? undefined : 'on';
	}
	if (state.changedFiles >= MANY_FILES) {
		return 'on';
	}
	return state.smallTask && state.routineRound ? 'off' : undefined;
}

/** Collects what one turn did since the last model request. One per turn. */
export class ReasoningFlow {
	private rounds = 0;
	private tools = 0;
	private routine = 0;
	private failed = false;

	noteTool(routine: boolean, failed: boolean): void {
		this.tools++;
		this.routine += routine ? 1 : 0;
		this.failed ||= failed;
	}

	/** The choice for the request that is about to be sent. Starts a new round. */
	next(input: { prompt: string; modeName?: string; nudged: boolean; tracker: VerificationTracker }): StepReasoning {
		const choice = reasoningForStep({
			firstRound: this.rounds === 0,
			smallTask: classifyTask({ query: input.prompt, modeName: input.modeName }).size === 'small',
			nudged: input.nudged,
			toolFailed: this.failed,
			checkFailed: input.tracker.status.lastCheckFailed,
			routineRound: this.tools > 0 && this.routine === this.tools,
			changedFiles: input.tracker.changedFiles.length,
		});
		this.rounds++;
		this.tools = 0;
		this.routine = 0;
		this.failed = false;
		return choice;
	}
}
