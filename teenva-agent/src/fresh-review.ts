import { REVIEW_CHECKLIST_TEXT } from './finish-review.ts';
import { redactSecrets } from './secrets.ts';
import type { ToolDefinition } from './types.ts';

/**
 * One review of a large change by the same model with fresh context: it sees the request, the diff and the checklist,
 * and none of the reasoning that led to the change. It can open and search files, and it cannot change anything.
 */

/** Most diff text the reviewer gets. A longer diff is cut and the reviewer is told. */
export const FRESH_REVIEW_MAX_DIFF_CHARS = 40_000;
const MAX_FINDINGS = 6;
const MAX_FINDING_CHARS = 300;

export const FRESH_REVIEW_SYSTEM = `You review a code change that someone else made. You see the request and the diff. Use read_file to open files and search to find text in the workspace. You cannot change anything.

The diff does not show the code that was not changed. Before you answer, open the changed files and look for code elsewhere that depends on what changed. When a name was changed or removed, search for its parts too, because code can build a name from a prefix and a variable.

Report only problems this change causes, or a part of the request it leaves out. Leave out style, praise, old problems and guesses. Open the file when you are not sure.

Check these points:
- ${REVIEW_CHECKLIST_TEXT}

Write one line per problem, the most serious first, at most ${MAX_FINDINGS} lines:
[high] path/to/file.ts:12 What is wrong and when it happens. Fix: what to do.
Use [high] for wrong behaviour, lost data or a security hole, and [medium] for anything else worth fixing.

If you find no such problem, answer only: No findings.`;

/** The only tools of the reviewer. The server keeps these names for a read-only request; it removes names it does not know. */
export const FRESH_REVIEW_TOOLS: readonly ToolDefinition[] = [
	{
		name: 'read_file',
		description: 'Read one workspace text file, at most 400 lines at a time. Pass startLine and endLine for a part of it.',
		inputSchema: {
			type: 'object',
			properties: { path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' } },
			required: ['path'],
			additionalProperties: false,
		},
	},
	{
		name: 'search',
		description: 'Find literal text in the workspace files. kind "files" finds files by name instead. path and glob narrow the search.',
		inputSchema: {
			type: 'object',
			properties: { query: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string' }, kind: { type: 'string', enum: ['lexical', 'files'] } },
			required: ['query'],
			additionalProperties: false,
		},
	},
];

/** Sent when the reviewer has read enough, so it still answers in time. */
export const FRESH_REVIEW_ANSWER_NOW = 'Stop reading now. Write your findings in the format above, or "No findings."';

export function freshReviewPrompt(input: { request?: string; files: readonly string[]; diff: string }): string {
	const cut = input.diff.length > FRESH_REVIEW_MAX_DIFF_CHARS;
	return [
		...(input.request?.trim() ? [`The request was:\n${redactSecrets(input.request.trim()).slice(0, 2_000)}`] : []),
		`Changed files:\n${input.files.slice(0, 40).map(file => `- ${file}`).join('\n')}`,
		`Diff:\n${redactSecrets(input.diff).slice(0, FRESH_REVIEW_MAX_DIFF_CHARS)}${cut ? '\n(The diff is cut here. Open the files for the rest.)' : ''}`,
	].join('\n\n');
}

/**
 * The findings of a review reply. Empty when it found nothing. Undefined when the reply has neither findings nor
 * "No findings", so the caller can tell a clean review from one that did not work.
 */
export function freshReviewFindings(reply: string | undefined): string[] | undefined {
	const lines = (reply ?? '').split('\n').map(line => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim());
	const findings = lines.filter(line => /^\**\[(?:high|medium)\]/i.test(line)).map(line => line.length > MAX_FINDING_CHARS ? `${line.slice(0, MAX_FINDING_CHARS)}…` : line);
	if (findings.length > 0) {
		return findings.slice(0, MAX_FINDINGS);
	}
	return lines.some(line => /^\**no findings\b/i.test(line)) ? [] : undefined;
}

export function freshReviewNudge(files: number, findings: readonly string[]): string {
	return `Before you finish: a separate review of your ${files} changed files reported this:\n${findings.map(line => `- ${line}`).join('\n')}\nThe reviewer can be wrong, so check each point against the code. Fix the ones that are real, or say in your answer why one is not a problem. Then run your check again and finish. You will not be asked twice.`;
}
