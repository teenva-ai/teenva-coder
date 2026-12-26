/**
 * Automatic review before `finish` (6.12.F3). Reviewing is optional for the model, so a large change often
 * finishes unreviewed. When more than N code files changed in a run, the runtime starts the existing `review`
 * subagent profile itself, once, and feeds its structured findings back as the finish refusal. The model fixes
 * what is real, and the next finish goes through. Pure helpers live here; `runtime.ts` does the wiring.
 *
 * Switches: `guards.autoReviewFiles` (0 = off) or `TEENVA_AUTO_REVIEW_FILES` (default 3). `guards.review: false`
 * also turns it off.
 */

export const DEFAULT_AUTO_REVIEW_FILES = 3;
/** Most diff text put into the review prompt. The reviewer can read the files for the rest. */
export const AUTO_REVIEW_MAX_DIFF_CHARS = 30_000;
const MAX_FINDINGS_CHARS = 4_000;

/** The threshold: an explicit option wins, then `TEENVA_AUTO_REVIEW_FILES`, then 3. 0 or a bad value means off or default. */
export function autoReviewThreshold(option: number | undefined, env: Record<string, string | undefined> = process.env): number {
	if (typeof option === 'number' && Number.isFinite(option)) {
		return Math.max(0, Math.floor(option));
	}
	const raw = (env.TEENVA_AUTO_REVIEW_FILES ?? '').trim();
	if (/^(off|false|no)$/i.test(raw)) {
		return 0;
	}
	if (/^\d+$/.test(raw)) {
		return Number(raw);
	}
	return DEFAULT_AUTO_REVIEW_FILES;
}

/** The task text handed to the review subagent. */
export function autoReviewPrompt(input: { files: readonly string[]; intent?: string; diff?: string }): string {
	const lines = [
		`Review the change made in this run. ${input.files.length} files changed:`,
		...input.files.slice(0, 40).map(file => `- ${file}`),
	];
	if (input.intent) {
		lines.push('', `The request was: ${input.intent.trim().slice(0, 800)}`);
	}
	lines.push('', input.diff ? reviewDiffBlock(input.diff) : 'No diff is available. Read the changed files.');
	return lines.join('\n');
}

/** The changes as the reviewer sees them. */
export function reviewDiffBlock(diff: string): string {
	const cut = diff.length > AUTO_REVIEW_MAX_DIFF_CHARS;
	return `Diff:\n${cut ? `${diff.slice(0, AUTO_REVIEW_MAX_DIFF_CHARS)}\n(diff cut; read the files for the rest)` : diff}`;
}

/** True when the review output is a findings table from `submit_review` (not "No findings" or an error). */
export function hasReviewFindings(output: string | undefined): boolean {
	return /^\| (?:Severity|Id) \|/m.test(output ?? '') && /^\| (?!-)(?!Severity|Id )/m.test(output ?? '');
}

/** The finish refusal that carries the findings. */
export function autoReviewNudge(files: number, findings: string): string {
	const shown = findings.length > MAX_FINDINGS_CHARS ? `${findings.slice(0, MAX_FINDINGS_CHARS)}\n(more findings cut)` : findings;
	return `An automatic review of your ${files}-file change found:\n${shown}\nCheck each finding against the code. Fix the ones that are real, or say why one is not a problem, then run your check again and finish. You will not be asked twice.`;
}
