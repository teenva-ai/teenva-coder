const BLOCKED = new Set([
	'rm', 'rmdir', 'unlink', 'mv', 'cp', 'dd', 'touch', 'mkdir', 'ln', 'chmod',
	'chown', 'truncate', 'install', 'patch', 'rsync', 'tee', 'sed',
]);

const GIT_READONLY = new Set(['status', 'diff', 'log', 'show']);
const READONLY = new Set(['ls', 'grep', 'cat', 'pwd']);
const WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Options before the git command that take no value and change nothing. */
const GIT_PLAIN_OPTIONS = new Set(['--no-pager', '-P', '-p', '--paginate', '--no-optional-locks', '--literal-pathspecs']);
const FIND_RUNS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const FIND_WRITES = new Set(['-delete', '-fprint', '-fprint0', '-fprintf', '-fls']);
/** The shell still changes the name of this option (`--out$x`, `{-a,-b}`), so it cannot be checked. */
const HIDDEN_OPTION = /^-(?:-[^=]*)?[$\{]|^\{.*(?:,|\.\.)|^\$(?:.*-|\n)/s;

export function planModeBlockReason(command: string): string | undefined {
	const { text, inner } = pullOutSubstitutions(command);
	for (const segment of splitSegments(text)) {
		const reason = segmentReason(segment.trim());
		if (reason) {
			return reason;
		}
	}
	for (const script of inner) {
		const reason = planModeBlockReason(script);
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
	return tokensReason(tokenize(segment));
}

function tokensReason(tokens: string[]): string | undefined {
	const command = tokens[0];
	if (!command) {
		return 'empty command';
	}
	if (WRAPPERS.has(command)) {
		// Only right after the shell name: in `bash run.sh -c ls` the `-c` belongs to the script.
		if (tokens[1] !== '-c') {
			return `${command} is not a read-only plan-mode command`;
		}
		const script = tokens[2];
		if (!script) {
			return `${command} -c is missing a script`;
		}
		return planModeBlockReason(script);
	}
	if (BLOCKED.has(command)) {
		return `${command} can modify files, and file modifications are blocked in plan mode`;
	}
	if (command === 'git') {
		const sub = gitSubcommand(tokens);
		if (sub && GIT_READONLY.has(sub)) {
			return gitWriteReason(tokens);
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
	if (command === 'find') {
		return findReason(tokens);
	}
	if (command === 'rg') {
		const option = tokens.find(token => /^--(?:pre|hostname-bin)(?:=|$)/.test(token) || HIDDEN_OPTION.test(token));
		return option && `rg ${option} can run another program, which is blocked in plan mode`;
	}
	if (READONLY.has(command)) {
		return undefined;
	}
	return `${command} is not a read-only plan-mode command`;
}

/** `-C <folder>` and other options with a value are returned as they are, so the value is never taken for the command. */
function gitSubcommand(tokens: string[]): string | undefined {
	return tokens.slice(1).find(token => !GIT_PLAIN_OPTIONS.has(token));
}

/** `log`, `diff` and `show` write a file with `--output`, which git also accepts shortened. */
function gitWriteReason(tokens: string[]): string | undefined {
	const option = tokens.find(token => /^--ou(?!tput-indicator)/.test(token) || HIDDEN_OPTION.test(token));
	return option && `git ${option} can write a file, and file modifications are blocked in plan mode`;
}

/** `find` may run a command with `-exec` when that command is read-only too, such as `grep`. */
function findReason(tokens: string[]): string | undefined {
	for (let i = 1; i < tokens.length; i++) {
		const token = tokens[i]!;
		if (FIND_WRITES.has(token) || HIDDEN_OPTION.test(token) || /^-.*[${]/s.test(token)) {
			return `find ${token} can modify files, and file modifications are blocked in plan mode`;
		}
		if (FIND_RUNS.has(token)) {
			const start = i + 1;
			do {
				i++;
			} while (i < tokens.length && tokens[i] !== ';' && !(tokens[i] === '+' && tokens[i - 1] === '{}'));
			const reason = tokensReason(tokens.slice(start, i));
			if (reason) {
				return `find ${token}: ${reason}`;
			}
		}
	}
	return undefined;
}

/** In PowerShell and cmd a backslash is part of a path and hides nothing. */
const BACKSLASH_ESCAPES = process.platform !== 'win32';

/** The end of a quote, `$(...)` or backtick part that starts before `from`: the index of `close`, or the end of the text. */
function closingIndex(text: string, from: number, close: string, escapes = close !== '\''): number {
	for (let i = from; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '\\' && escapes && BACKSLASH_ESCAPES) {
			i++;
		} else if (ch === close) {
			return i;
		} else if (close === '\'' || close === '`') {
			continue;
		} else if (ch === '`') {
			i = closingIndex(text, i + 1, '`');
		} else if (text.startsWith('$(', i)) {
			i = closingIndex(text, i + 2, ')');
		} else if (close === ')' && ch === '(') {
			i = closingIndex(text, i + 1, ')');
		} else if (close === ')' && (ch === '"' || ch === '\'')) {
			i = closingIndex(text, i + 1, ch, ch === '"' || text[i - 1] === '$');
		}
	}
	return text.length;
}

/**
 * Takes out the commands that run inside another one: `$(...)`, backticks and `<(...)`, also between double quotes.
 * Joins continued lines, and drops quote marks from comments, so an apostrophe there cannot hide the next line.
 */
function pullOutSubstitutions(command: string): { text: string; inner: string[] } {
	const inner: string[] = [];
	let text = '';
	let quote: string | undefined;
	let ansi = false;
	let comment = false;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (ch === '\\' && BACKSLASH_ESCAPES && !comment && (quote !== '\'' || ansi)) {
			const next = command[++i] ?? '';
			// `$'a\nb'` can hold a line break in many spellings, so every escape in it counts as one.
			text += ansi ? '\n' : next === '\n' ? '' : ch + next;
			continue;
		}
		if (quote !== '\'') {
			const opener = command.startsWith('$(', i) || (!quote && command.startsWith('<(', i)) ? 2 : ch === '`' ? 1 : 0;
			if (opener > 0) {
				const end = closingIndex(command, i + opener, opener === 2 ? ')' : '`');
				const script = command.slice(i + opener, end);
				inner.push(opener === 2 ? script : script.replace(/\\([`$\\])/g, '$1'));
				text += '$()';
				i = end;
				continue;
			}
		}
		if (quote) {
			if (ch === quote) {
				quote = undefined;
				ansi = false;
			}
		} else if (ch === '\n') {
			comment = false;
		} else if (ch === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]!))) {
			comment = true;
		} else if (ch === '"' || ch === '\'') {
			if (comment) {
				continue;
			}
			quote = ch;
			ansi = ch === '\'' && command[i - 1] === '$';
		}
		text += ch;
	}
	return { text, inner };
}

interface ShellChar {
	raw: string;
	/** What the program gets. Empty for a quote mark. */
	value: string;
	/** Not quoted and not escaped, so the shell gives it a meaning. */
	open: boolean;
}

function* shellChars(text: string): Generator<ShellChar> {
	let quote: string | undefined;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		const next = text[i + 1];
		if (ch === '\\' && BACKSLASH_ESCAPES && quote !== '\'' && next !== undefined) {
			yield { raw: ch + next, value: quote && !'"$`\\'.includes(next) ? ch + next : next, open: false };
			i++;
		} else if (quote ? ch === quote : ch === '"' || ch === '\'') {
			quote = quote ? undefined : ch;
			yield { raw: ch, value: '', open: false };
		} else {
			yield { raw: ch, value: ch, open: !quote };
		}
	}
}

/** The commands of a line. `;`, `|`, `&` and a line break all start a new one. `&&` and `||` leave an empty part between. */
function splitSegments(command: string): string[] {
	const parts: string[] = [];
	let current = '';
	for (const char of shellChars(command)) {
		if (char.open && ';|&\n'.includes(char.raw)) {
			parts.push(current);
			current = '';
		} else {
			current += char.raw;
		}
	}
	parts.push(current);
	return parts;
}

function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = '';
	for (const char of shellChars(input)) {
		if (!char.open || !/\s/.test(char.raw)) {
			current += char.value;
		} else if (current) {
			tokens.push(current);
			current = '';
		}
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
	const { text, inner } = pullOutSubstitutions(command);
	const segments = splitSegments(text).map(segment => segment.trim()).filter(segment => segment.length > 0);
	if (segments.length === 0) {
		return true;
	}
	return segments.some(segment => !segmentIsAllowlisted(segment)) || inner.some(terminalNeedsApproval);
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
		const sub = gitSubcommand(tokens);
		return sub !== undefined && AUTO_GIT.has(sub) && !gitWriteReason(tokens);
	}
	if (PACKAGE_MANAGERS.has(command)) {
		const sub = tokens[1];
		if (sub === 'test') {
			return true;
		}
		return sub === 'run' && AUTO_NPM_SCRIPTS.has(tokens[2] ?? '');
	}
	// `npx tsc` without TypeScript in the project is stopped before this, see `npxTscBlockReason`.
	if (command === 'npx' && tokens[/^--no(?:-install)?$/.test(tokens[1] ?? '') ? 2 : 1] === 'tsc') {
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
	return [...shellChars(segment)].some(char => char.open && char.raw === '>');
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
			message: `The plan was not accepted yet (${this.rejections}/${MAX_PLAN_REJECTIONS}). Fix these points, then call the same tool again with the full plan:\n${problems.map(problem => `- ${problem}`).join('\n')}`,
		};
	}
}

/** The line added to an accepted plan that still has problems. */
export function planWarningNote(warnings: readonly string[]): string {
	return `\n\n(Plan check: the plan was accepted with open issues: ${warnings.join(' ')})`;
}
