import { createHash } from 'node:crypto';

/** Short notes for habits a smaller model skips. Each one is sent at most once or twice per turn and never blocks. */

const BUG_REPORT = /\b(?:bugs?|crash(?:es|ed|ing)?|exception|stack ?trace|traceback|regression|broken|(?:is|are|does|do|did|has|was)(?:n'?t| not) (?:work|show|sav|updat|load|respond|return|appear|open)\w*|not working|stopped working|(?:tests?|build|it|command)\W{1,3}(?:is |are |now )?fail(?:s|ed|ing)?|failing tests?|fails? (?:when|with|on|if)|wrong (?:results?|values?|output|numbers?|total|order|date)|throws?|error (?:when|message|on|in)|gets? (?:an? )?error|instead of (?:the )?(?:expected|correct))\b/i;
/** Requests about error handling name the same words but report no bug. */
const NOT_A_REPORT = /^\s*(?:add|create|write|implement|build|explain|what|why do we|how (?:do|does|can|should)|rename|document)\b/i;

export function isBugReport(prompt: string): boolean {
	return BUG_REPORT.test(prompt) && !NOT_A_REPORT.test(prompt);
}

const FIX_REQUEST = /\b(?:fix(?:e[sd])?|wrong|incorrect|tim(?:es?|ed|ing) out|timeouts?)\b/i;

/** Wider than a bug report: any request to put something right. The project's tests must run before such a change is called done. */
export function asksForFix(prompt: string): boolean {
	return isBugReport(prompt) || FIX_REQUEST.test(prompt);
}

export const BUG_REPORT_NOTE = 'This reads like a bug report. Reproduce it before you edit: run the failing test, or write the smallest one that shows the problem. Then state one likely cause, fix that cause, and run the same check again. If it cannot be reproduced here, say so.';

export const FAILED_CHECK_NOTE = 'Before you edit again, say in one sentence what caused this failure.';

export const NO_PROGRESS_NOTE = 'The last calls returned nothing you had not already seen. Use what you know now, or try a different approach.';

const STALLED_CALLS = 4;
const MAX_NOTES = 2;

/**
 * Notices when a turn goes in circles: several calls in a row whose result was already seen since the last edit.
 * It catches near-identical calls and alternating ones, which the identical-call check does not.
 */
export class ProgressWatch {
	private readonly seen = new Set<string>();
	private repeats = 0;
	private notes = 0;

	/** A note for this result, or undefined. */
	note(tool: string, output: string, edited: boolean): string | undefined {
		if (edited) {
			this.seen.clear();
			this.repeats = 0;
			return undefined;
		}
		// Durations and process ids differ between two runs that say the same.
		const text = output.replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b|\b(?:pid|id)[ =:]\S+/gi, '').replace(/\s+/g, ' ').trim();
		const key = createHash('sha1').update(`${tool}\0${text}`).digest('base64');
		if (!this.seen.has(key)) {
			this.seen.add(key);
			this.repeats = 0;
			return undefined;
		}
		this.repeats++;
		if (this.repeats < STALLED_CALLS || this.notes >= MAX_NOTES) {
			return undefined;
		}
		this.repeats = 0;
		this.notes++;
		return NO_PROGRESS_NOTE;
	}
}
