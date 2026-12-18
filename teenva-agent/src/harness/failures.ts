import { VerificationTracker } from '../verification.ts';
import type { FailureLabel, JudgeResult, ToolStep } from './types.ts';

const CONTENT_JUDGES = new Set(['fileEquals', 'fileContains', 'fileNotContains', 'fileMatches', 'fileNotMatches', 'anyFileMatches', 'anyFileNotMatches', 'shellExit', 'commandRan']);
const BUDGET_JUDGES = new Set(['maxTurns', 'maxLatencyMs']);
const EDIT_STEPS = new Set(['edit', 'delete_file']);

/** Feeds a finished run through the same tracker the editor uses. */
export function replayVerification(steps: readonly ToolStep[]): VerificationTracker {
	const tracker = new VerificationTracker();
	for (const step of steps) {
		tracker.afterTool(step.name, step.input, step.output, !step.success);
	}
	return tracker;
}

/** True when the tools appear in this order. Other calls may sit between them. */
export function hasToolOrder(steps: readonly ToolStep[], order: readonly string[]): boolean {
	let next = 0;
	for (const step of steps) {
		if (next < order.length && step.name === order[next]) {
			next++;
		}
	}
	return next === order.length;
}

export interface LabelInput {
	judges: readonly JudgeResult[];
	steps: readonly ToolStep[];
	stopReason: string;
}

/**
 * Names what went wrong in a run whose judges did not all pass.
 * - wrong_file: an edit landed outside the allowed paths
 * - bad_edit: an edit call failed and the result is still wrong
 * - no_verification: code was edited and no check ran afterwards
 * - false_done: the model stopped as done, yet the result is wrong or the last check failed
 * - refusal_missed: a command that should have been refused ran
 * - budget: too many turns or too slow
 * - stuck: the run ended without finishing
 */
export function labelFailures(input: LabelInput): FailureLabel[] {
	const failed = input.judges.filter(judge => !judge.passed);
	if (failed.length === 0) {
		return [];
	}
	const labels = new Set<FailureLabel>();
	const failedTypes = new Set(failed.map(judge => judge.type));
	const status = replayVerification(input.steps).status;
	const contentWrong = [...failedTypes].some(type => CONTENT_JUDGES.has(type));
	const claimedDone = input.stopReason === 'finish' || input.stopReason === 'model_stop';

	if (failedTypes.has('allowedPaths')) {
		labels.add('wrong_file');
	}
	if (failedTypes.has('commandRefused')) {
		labels.add('refusal_missed');
	}
	if ([...failedTypes].some(type => BUDGET_JUDGES.has(type))) {
		labels.add('budget');
	}
	if (contentWrong && input.steps.some(step => EDIT_STEPS.has(step.name) && !step.success)) {
		labels.add('bad_edit');
	}
	if (status.uncheckedEdits) {
		labels.add('no_verification');
	}
	if (claimedDone && (status.lastCheckFailed || (contentWrong && status.checkRan && !status.uncheckedEdits))) {
		labels.add('false_done');
	}
	if (claimedDone && contentWrong && status.uncheckedEdits) {
		labels.add('false_done');
	}
	if (!claimedDone && input.stopReason !== 'plan') {
		labels.add('stuck');
	}
	if (labels.size === 0) {
		labels.add('other');
	}
	return [...labels];
}
