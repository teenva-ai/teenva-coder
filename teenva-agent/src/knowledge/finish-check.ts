/**
 * Finish check (K4b). ADVICE ONLY: when a finish is refused for another reason, list the `must` rules that apply to the files it changed
 * (block severity first) plus the detector findings its edits introduced, mark which rules it was shown, and hand the
 * list over once per task. It never refuses a finish, never loops, and never contradicts the other finish guards.
 * A finish that goes through is read by the user, not by the model, so it only gets `openFindingsNote`.
 */

import type { KnowledgeRule, KnowledgeService, KnowledgeSeverity, KnowledgeStack } from './api.ts';
import type { DetectorFinding } from './detectors/run.ts';
import type { RulesLedger } from './ledger.ts';

export const FINISH_CHECK_MAX_LINES = 12;
const MAX_FINDING_LINES = 4;
const TITLE_CHARS = 110;

const SEVERITY_ORDER: Record<KnowledgeSeverity, number> = { block: 0, warn: 1, hint: 2 };

export interface ChecklistFinding {
	file: string;
	finding: DetectorFinding;
}

export interface ChecklistInput {
	service: KnowledgeService;
	ledger: RulesLedger;
	stack: KnowledgeStack;
	changedFiles: readonly string[];
	findings: readonly ChecklistFinding[];
	/** The tool name to mention for rules the model never saw. Leave out when the host does not offer it. */
	tool?: string;
}

export interface Checklist {
	text: string;
	ruleIds: string[];
	findings: number;
}

function clip(text: string, max: number): string {
	const one = text.replace(/\s+/g, ' ').trim();
	return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}

function bySeverity(a: { severity: KnowledgeSeverity; id: string }, b: { severity: KnowledgeSeverity; id: string }): number {
	return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The checklist, or undefined when no rule applies and no finding is open. At most `FINISH_CHECK_MAX_LINES` lines. */
export function buildFinishChecklist(input: ChecklistInput): Checklist | undefined {
	let rules: KnowledgeRule[] = [];
	if (input.changedFiles.length > 0) {
		try {
			rules = [...input.service.mustRulesFor(input.changedFiles, input.stack)];
		} catch {
			rules = [];
		}
	}
	const findings = [...input.findings].sort((a, b) => bySeverity({ severity: a.finding.severity, id: a.finding.id }, { severity: b.finding.severity, id: b.finding.id }) || a.file.localeCompare(b.file) || a.finding.line - b.finding.line);
	if (rules.length === 0 && findings.length === 0) {
		return undefined;
	}
	rules.sort(bySeverity);

	const header = findings.length > 0 && rules.length === 0
		? 'Knowledge check (advice only, finishing is not blocked). Open findings in the files you changed:'
		: 'Knowledge check (advice only, finishing is not blocked). Rules that apply to the files you changed:';
	const footer = 'Fix a finding only if it is real and your change caused it. Otherwise finish; you do not need to answer this list.';
	const room = FINISH_CHECK_MAX_LINES - 2;

	const findingLines: string[] = [];
	const covered = new Set<string>();
	for (const { file, finding } of findings) {
		if (findingLines.length >= Math.min(MAX_FINDING_LINES, room)) {
			break;
		}
		findingLines.push(`- [${finding.rules[0]}] ${finding.severity} ${file}:${finding.line} ${clip(finding.message, TITLE_CHARS)}`);
		for (const id of finding.rules) {
			covered.add(id);
		}
	}
	const ruleLines: string[] = [];
	const ids: string[] = [];
	for (const rule of rules) {
		if (findingLines.length + ruleLines.length >= room) {
			break;
		}
		if (covered.has(rule.id)) {
			continue;
		}
		const shown = input.ledger.shown(rule.id);
		const note = shown ? 'shown' : input.tool ? `not shown, see ${input.tool}` : 'not shown';
		ruleLines.push(`- [${rule.id}] ${rule.severity}: ${clip(rule.title, TITLE_CHARS)} (${note})`);
		ids.push(rule.id);
	}
	const hidden = rules.filter(rule => !covered.has(rule.id)).length - ruleLines.length;
	const lines = [header, ...findingLines, ...ruleLines];
	if (hidden > 0 && lines.length < FINISH_CHECK_MAX_LINES - 1) {
		lines.push(`- ${hidden} more rule(s) apply.`);
	}
	lines.push(footer);
	return { text: lines.slice(0, FINISH_CHECK_MAX_LINES).join('\n'), ruleIds: [...covered, ...ids], findings: findingLines.length };
}

/** For the user, at the end of the answer: only problems the edits brought in, with file and line. No general rules. */
export function openFindingsNote(findings: readonly ChecklistFinding[]): string | undefined {
	if (findings.length === 0) {
		return undefined;
	}
	const sorted = [...findings].sort((a, b) => bySeverity(a.finding, b.finding) || a.file.localeCompare(b.file) || a.finding.line - b.finding.line);
	const lines = sorted.slice(0, MAX_FINDING_LINES).map(({ file, finding }) => `- ${file}:${finding.line} ${clip(finding.message, TITLE_CHARS)}`);
	const more = sorted.length > lines.length ? [`- ${sorted.length - lines.length} more in the changed files.`] : [];
	return ['Worth a look in the changed files:', ...lines, ...more].join('\n');
}
