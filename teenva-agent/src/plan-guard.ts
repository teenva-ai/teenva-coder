const BLOCKED = new Set([
	'rm', 'rmdir', 'unlink', 'mv', 'cp', 'dd', 'touch', 'mkdir', 'ln', 'chmod',
	'chown', 'truncate', 'install', 'patch', 'rsync', 'tee', 'sed',
]);

const GIT_READONLY = new Set(['status', 'diff', 'log', 'show']);
const READONLY = new Set(['ls', 'rg', 'grep', 'find', 'cat', 'pwd']);
const WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

export function planModeBlockReason(command: string): string | undefined {
	for (const segment of splitSegments(command)) {
		const reason = segmentReason(segment.trim());
		if (reason) {
			return reason;
		}
	}
	return undefined;
}

function segmentReason(segment: string): string | undefined {
	if (!segment) {
		return undefined;
	}
	if (hasRedirect(segment)) {
		return 'output redirection can modify files, and file modifications are blocked in plan mode';
	}
	const tokens = tokenize(segment);
	const command = tokens[0];
	if (!command) {
		return 'empty command';
	}
	if (WRAPPERS.has(command)) {
		const flag = tokens.indexOf('-c');
		if (flag === -1) {
			return `${command} is not a read-only plan-mode command`;
		}
		const script = tokens[flag + 1];
		if (!script) {
			return `${command} -c is missing a script`;
		}
		return planModeBlockReason(script);
	}
	if (BLOCKED.has(command)) {
		return `${command} can modify files, and file modifications are blocked in plan mode`;
	}
	if (command === 'git') {
		const sub = tokens.slice(1).find(token => !token.startsWith('-'));
		if (sub && GIT_READONLY.has(sub)) {
			return undefined;
		}
		return `git ${sub ?? ''} is not a read-only plan-mode command`.replace('  ', ' ');
	}
	if (PACKAGE_MANAGERS.has(command)) {
		const sub = tokens[1];
		if (sub === '--version' || sub === '-v') {
			return undefined;
		}
		return `${command} ${sub ?? ''} is not a read-only plan-mode command`.trim();
	}
	if (READONLY.has(command)) {
		return undefined;
	}
	return `${command} is not a read-only plan-mode command`;
}

function splitSegments(command: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			current += ch;
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			current += ch;
			continue;
		}
		const next = command[i + 1];
		if (ch === ';' || (ch === '&' && next === '&') || (ch === '|' && next === '|') || ch === '|') {
			parts.push(current);
			current = '';
			if (ch !== ';') {
				i++;
			}
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts;
}

function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (const ch of input) {
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = '';
			}
			continue;
		}
		current += ch;
	}
	if (current) {
		tokens.push(current);
	}
	return tokens;
}

const AUTO_GIT = new Set(['status', 'diff', 'log', 'show']);
const AUTO_NPM_SCRIPTS = new Set(['test', 'lint', 'typecheck']);

/** Allowlisted commands run without a card. Everything else waits for approval. */
export function terminalNeedsApproval(command: string): boolean {
	const segments = splitSegments(command).map(segment => segment.trim()).filter(segment => segment.length > 0);
	if (segments.length === 0) {
		return true;
	}
	return segments.some(segment => !segmentIsAllowlisted(segment));
}

function segmentIsAllowlisted(segment: string): boolean {
	if (hasRedirect(segment)) {
		return false;
	}
	const tokens = tokenize(segment);
	const command = tokens[0];
	if (!command || WRAPPERS.has(command)) {
		return false;
	}
	if (command === 'git') {
		const sub = tokens.slice(1).find(token => !token.startsWith('-'));
		return sub !== undefined && AUTO_GIT.has(sub);
	}
	if (PACKAGE_MANAGERS.has(command)) {
		const sub = tokens[1];
		if (sub === 'test') {
			return true;
		}
		return sub === 'run' && AUTO_NPM_SCRIPTS.has(tokens[2] ?? '');
	}
	if (command === 'npx' && tokens[1] === 'tsc') {
		return true;
	}
	if (command === 'tsc' || command === 'pytest') {
		return true;
	}
	if ((command === 'cargo' || command === 'go') && tokens[1] === 'test') {
		return true;
	}
	return false;
}

function hasRedirect(segment: string): boolean {
	let quote: string | undefined;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			continue;
		}
		if (ch === '>') {
			return true;
		}
	}
	return false;
}

// ---------------------------------------------------------------------------------------------
// Plan quality (4.3.F2). A weak model often presents a plan with no files, no way to check it and no risks.
// The validator is deterministic and has no opinion on whether the plan is a good idea.
// ---------------------------------------------------------------------------------------------

/** A plan is sent back for repair at most this many times, then accepted with a warning. */
export const MAX_PLAN_REJECTIONS = 2;
/** A step longer than this, or naming this many files, is too big to check. */
const MAX_STEP_CHARS = 350;
const MAX_STEP_FILES = 5;
/** At most this many steps and files is a trivial plan, which is not held to the full rules. */
const TRIVIAL_STEPS = 3;
const TRIVIAL_FILES = 1;

const STEP_LINE = /^\s*(?:[-*+]|\d+[.)]|step\s*\d+\s*[:.)-]?)\s*(?:\[[ xX]\]\s*)?(.*)$/i;
const FILE_REF = /(?:[\w@.~-]+\/)+[\w@.-]+\.\w{1,8}|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php|css|scss|html|json|ya?ml|md|toml|sql|sh|vue|svelte|swift|c|cc|cpp|h|hpp)\b/g;
const VERIFY_WORD = /\b(?:verif\w*|tests?|testing|typecheck|type-check|lint|build|compile|tsc|pytest|vitest|jest|get_errors|run the|check that|validate|assert)\b/i;
const RISK_WORD = /\b(?:risks?|edge cases?|rollback|roll back|caveats?|assumptions?|trade-?offs?|breaking|backward|regression|mitigat\w*)\b/i;

export interface PlanReport {
	problems: string[];
	steps: number;
	files: string[];
	trivial: boolean;
}

function planSteps(plan: string): string[] {
	const steps: string[] = [];
	for (const line of plan.split('\n')) {
		const match = STEP_LINE.exec(line);
		if (match) {
			steps.push(match[1]!.trim());
		}
	}
	return steps;
}

function fileRefs(text: string): string[] {
	return [...new Set(text.match(FILE_REF) ?? [])];
}

/** Checks a plan for the problems that make it hard to approve or to follow. Public for tests. */
export function validatePlan(plan: string): PlanReport {
	const text = plan.trim();
	const steps = planSteps(text);
	const files = fileRefs(text);
	const trivial = steps.length <= TRIVIAL_STEPS && files.length <= TRIVIAL_FILES;
	const problems: string[] = [];

	if (text.length < 15) {
		return { problems: ['The plan is empty or only a few words. Say what you will change and how you will check it.'], steps: steps.length, files, trivial };
	}

	const emptySteps = steps.filter(step => fileRefs(step).length === 0 && step.split(/\s+/).filter(word => /\w/.test(word)).length < 2 || /^(?:tbd|todo|\.{2,}|…|n\/a)$/i.test(step));
	if (steps.length > 0 && emptySteps.length > 0) {
		problems.push(`${emptySteps.length} step${emptySteps.length === 1 ? ' is' : 's are'} empty or too vague ("${emptySteps[0]!.slice(0, 40)}"). Give each step one concrete action.`);
	}
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const step of steps) {
		const key = step.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
		if (key && seen.has(key)) {
			duplicates.add(step.slice(0, 50));
		}
		seen.add(key);
	}
	if (duplicates.size > 0) {
		problems.push(`Duplicate step: "${[...duplicates][0]}". Remove it or say what is different.`);
	}

	if (trivial) {
		return { problems, steps: steps.length, files, trivial };
	}

	if (files.length === 0) {
		problems.push('No file is named. List the files you will change, with the path, in the step that changes each.');
	}
	if (steps.length === 0) {
		problems.push('The plan is prose with no steps. Write numbered steps, each one small action.');
	}
	if (!VERIFY_WORD.test(text)) {
		problems.push('There is no verification. Add a step that says how you will check the work (the test or build command, or get_errors).');
	}
	if (files.length >= 2 && !RISK_WORD.test(text)) {
		problems.push('This plan changes several files but has no risks. Add a "Risks" line: what could break, and what you will do about it.');
	}
	const big = steps.filter(step => step.length > MAX_STEP_CHARS || fileRefs(step).length >= MAX_STEP_FILES);
	if (big.length > 0) {
		problems.push(`Step "${big[0]!.slice(0, 50)}..." is too big (over ${MAX_STEP_CHARS} characters or ${MAX_STEP_FILES} files). Split it so each step changes one thing.`);
	}
	return { problems, steps: steps.length, files, trivial };
}

export interface PlanVerdict {
	accept: boolean;
	/** For a rejection: what to tell the model. For an acceptance after the cap: nothing. */
	message?: string;
	/** Problems that remain when the plan is accepted anyway. */
	warnings?: string[];
}

/**
 * Remembers how often a plan was sent back. Two repairs are allowed, then the plan is accepted with a warning,
 * so a model that cannot fix it still gets its plan in front of the user.
 */
export class PlanQualityGate {
	private rejections = 0;

	get rejectionCount(): number {
		return this.rejections;
	}

	review(plan: string): PlanVerdict {
		const { problems } = validatePlan(plan);
		if (problems.length === 0) {
			return { accept: true };
		}
		if (this.rejections >= MAX_PLAN_REJECTIONS) {
			return { accept: true, warnings: problems };
		}
		this.rejections++;
		return {
			accept: false,
			message: `present_plan was not accepted yet (${this.rejections}/${MAX_PLAN_REJECTIONS}). Fix these and call present_plan again with the full plan:\n${problems.map(problem => `- ${problem}`).join('\n')}`,
		};
	}
}

/** The line added to an accepted plan that still has problems. */
export function planWarningNote(warnings: readonly string[]): string {
	return `\n\n(Plan check: the plan was accepted with open issues: ${warnings.join(' ')})`;
}

/** Rule ids that count as a system-design knowledge hit before present_plan (7.3.F1). */
export const SYSTEM_DESIGN_RULE_ID = /^(?:ARC-|DS-|API-(?:CON|REST|IDEM|ERR|CACHE|VER)-)/;

export function isSystemDesignRuleId(id: string): boolean {
	return SYSTEM_DESIGN_RULE_ID.test(id.trim().toUpperCase());
}

/**
 * Plan mode must consult system-design knowledge (best_practices or a shown ARC/DS/API rule)
 * before present_plan. One refusal with a nudge, then accept with a warning.
 */
export class PlanKnowledgeGate {
	private hits = 0;
	private rejections = 0;

	get hitCount(): number {
		return this.hits;
	}

	/** A successful best_practices pull counts even when ids are not parsed. */
	noteBestPractices(): void {
		this.hits++;
	}

	/** Digest / turn / attach / tool rule ids that are system-design. */
	noteRuleIds(ids: readonly string[]): void {
		if (ids.some(id => isSystemDesignRuleId(id))) {
			this.hits++;
		}
	}

	review(): PlanVerdict {
		if (this.hits > 0) {
			return { accept: true };
		}
		if (this.rejections >= 1) {
			return {
				accept: true,
				warnings: ['No system-design knowledge hit before present_plan; accepted after one nudge.'],
			};
		}
		this.rejections++;
		return {
			accept: false,
			message:
				'present_plan needs a system-design knowledge hit first (P0-C / 7.3.F1). '
				+ 'Call best_practices with a query about architecture, APIs, boundaries or trade-offs '
				+ '(for example "system design for this feature" or "idempotent refund API"), then call present_plan again with the full plan.',
		};
	}
}
