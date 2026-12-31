/**
 * Review before finishing a multi-file change (4.7.F2).
 *
 * L0 (any model, no account): the nudge tells the agent to review its own diff against a short checklist, or to
 * start one review subagent when the change is large. L1 (signed in, server advertises `review` / `security_scan`): the diff is
 * redacted and sent to the Teenva backend, and high and medium findings go into the nudge. A backend failure is
 * silent and falls back to L0. The caller nudges at most once per turn.
 */

import type { BackendBoost } from './backend-boost.ts';
import { reviewDiff, scanSecurity, type ReviewFinding, type SecurityFinding } from './coding-intel-client.ts';
import { REVIEW_CHECKLIST } from './review-checklists.ts';
import { redactSecrets } from './secrets.ts';

/** Review is required when the turn changed at least this many files... */
export const REVIEW_MIN_FILES = 3;
/** ...or at least this many lines. */
export const REVIEW_MIN_CHANGED_LINES = 150;
/** Most diff text sent to the backend. The rest is cut. */
export const REVIEW_MAX_DIFF_CHARS = 120_000;
const MAX_FINDINGS_SHOWN = 8;
const MAX_FINDING_CHARS = 220;

/**
 * The part of `BackendBoost` this module uses. A test passes a stub. The editor passes the singleton
 * that `teenvaBackend.ts` creates.
 */
export type FinishReviewBackend = Pick<BackendBoost, 'has' | 'post'>;

let provider: () => FinishReviewBackend | undefined = () => undefined;

/** The editor registers its backend here once it exists. The default is "no backend", which is the L0 path. */
export function setFinishReviewBackendProvider(next: (() => FinishReviewBackend | undefined) | undefined): void {
	provider = next ?? (() => undefined);
}

export function currentFinishReviewBackend(): FinishReviewBackend | undefined {
	try {
		return provider();
	} catch {
		return undefined;
	}
}

/** The shared review checklist (`review-checklists.ts`) as the lines of the L0 nudge. */
export const REVIEW_CHECKLIST_TEXT = REVIEW_CHECKLIST.map(item => `${item.id}: ${item.check}`).join('\n- ');

export interface ChangeStats {
	/** Files changed in this turn. */
	files: number;
	/** Lines added plus removed, when the host knows it. */
	changedLines?: number;
}

/** True when the change is large enough to need one review pass. */
export function needsReview(stats: ChangeStats): boolean {
	return stats.files >= REVIEW_MIN_FILES || (stats.changedLines ?? 0) >= REVIEW_MIN_CHANGED_LINES;
}

export interface ReviewNudgeInput extends ChangeStats {
	/** Unified diff of the turn, when the host can produce one. Redacted before it leaves the machine. */
	diff?: string;
	intent?: string;
	changedPaths?: string[];
	backend?: FinishReviewBackend;
	/** Checklist lines for L0, joined with newline and dash. Defaults to REVIEW_CHECKLIST. */
	checklist?: string;
}

function findingLine(finding: { severity: string; file: string; line: number; finding: string; suggestion?: string; fix?: string }, tag: string): string {
	const text = `${finding.finding}${finding.suggestion ? ` Fix: ${finding.suggestion}` : finding.fix ? ` Fix: ${finding.fix}` : ''}`;
	return `- [${finding.severity}${tag}] ${finding.file}:${finding.line} ${text}`.slice(0, MAX_FINDING_CHARS);
}

/** High and medium findings from the backend, or undefined when the backend gave no answer. */
export async function backendFindings(backend: FinishReviewBackend, input: ReviewNudgeInput): Promise<string[] | undefined> {
	const diff = redactSecrets(input.diff ?? '').slice(0, REVIEW_MAX_DIFF_CHARS);
	if (!diff.trim()) {
		return undefined;
	}
	const files = input.changedPaths?.slice(0, 40);
	const [review, security] = await Promise.all([
		reviewDiff(backend as BackendBoost, diff, { intent: input.intent ? redactSecrets(input.intent).slice(0, 2_000) : undefined, files }).catch(() => undefined),
		scanSecurity(backend as BackendBoost, diff, { files }).catch(() => undefined),
	]);
	if (!review && !security) {
		return undefined;
	}
	const important = (severity: string) => severity === 'high' || severity === 'medium';
	const lines: string[] = [];
	for (const finding of (review?.findings ?? []) as ReviewFinding[]) {
		if (important(finding.severity)) {
			lines.push(findingLine(finding, ''));
		}
	}
	for (const finding of (security?.findings ?? []) as SecurityFinding[]) {
		if (important(finding.severity)) {
			lines.push(findingLine(finding, ` ${finding.cwe}`));
		}
	}
	// High findings first, then the order the server gave.
	lines.sort((a, b) => Number(b.startsWith('- [high')) - Number(a.startsWith('- [high')));
	return lines;
}

/**
 * The message to show before the model finishes, or undefined when no review is needed or the backend review
 * came back clean. At most once per turn is the caller's job.
 */
export async function reviewNudge(input: ReviewNudgeInput): Promise<string | undefined> {
	if (!needsReview(input)) {
		return undefined;
	}
	const backend = input.backend ?? currentFinishReviewBackend();
	if (backend && input.diff) {
		let findings: string[] | undefined;
		try {
			findings = await backendFindings(backend, input);
		} catch {
			findings = undefined;
		}
		if (findings && findings.length > 0) {
			const shown = findings.slice(0, MAX_FINDINGS_SHOWN).join('\n');
			const more = findings.length > MAX_FINDINGS_SHOWN ? `\n(${findings.length - MAX_FINDINGS_SHOWN} more not shown)` : '';
			return `Before you finish: an independent review of your ${input.files} changed files found problems:\n${shown}${more}\nFix each one that is real, or say why it is not a problem, then run your check again and finish.`;
		}
		if (findings) {
			return undefined;
		}
	}
	const checklist = input.checklist ?? REVIEW_CHECKLIST_TEXT;
	return `Before you finish: this change touches ${input.files} files, so review it once. Read the diff yourself, or start one review subagent if the change is large. Ask that subagent for findings with paths and what it did not check. Then check these points:\n- ${checklist}\nFix real problems that this change caused, run your check again, then finish. You will not be asked twice.`;
}
