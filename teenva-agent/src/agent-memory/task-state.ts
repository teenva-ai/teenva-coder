import { extractChecklist } from '../requirements-check.ts';
import { redactSecrets } from '../secrets.ts';
import { textBytes } from './limits.ts';
import { ReadLog, type ReadEntry } from './read-log.ts';
import { asRecord, clip, hashText, identifiers, queryTerms, rangeText, span, str, type LineRange } from './text.ts';

export type Status = 'open' | 'done' | 'dropped';

export interface Requirement { text: string; status: Status }
export interface Step { id: string; text: string; status: string }
export interface Finding {
	text: string;
	path?: string;
	symbol?: string;
	range?: LineRange;
	/** Hash of the lines the finding is about. */
	hash?: string;
	stale?: boolean;
	step: number;
}
export interface Decision { text: string; path?: string; step: number }
export interface SearchEntry { query: string; files: string[]; hits: Array<{ path: string; line: number }>; step: number }
export interface EditEntry { path: string; range?: LineRange; diff: string; step: number }
export interface CheckEntry { command: string; passed: boolean; errors: string[]; step: number }

const MAX_FINDINGS = 40;
const MAX_PER_STEP = 3;
const FINDING_CHARS = 200;
const MAX_LOG = 30;

const CONCLUSION = /\b(?:bug|cause|because|root|issue|problem|wrong|missing|fails?|broken|instead|only|never|always|returns?|calls?|uses?|handles?|stores?|creates?|drops?|sets?|checks?|validates?|depends?|means|is (?:the|a|an|not|where|called|used|defined|stored|set)|are (?:the|not|stored|created|used)|lives? in|defined in|found)\b/i;
const DECISION = /\b(?:I(?:'ll| will| am going to|'m going to)|let's|decided|choose|chose|going with|the (?:fix|plan|approach) is|best (?:to|approach)|we(?:'ll| will| should))\b/i;
const QUESTION = /\b(?:need to (?:find|check|see|know|understand)|not sure|unclear|wonder|still (?:need|have) to|where (?:is|does)|how (?:is|does))\b/i;
/** Plans and guesses are not findings. */
const PLAN_OR_GUESS = /\b(?:need to|plan to|going to|maybe|might|let me|i'?ll|i will|should check|could be|probably)\b/i;
const ANSWER_CHARS = 400;
const PATH = /(?:[\w.@-]+\/)*[\w@-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|c|h|sql|ya?ml|json|toml|md|css|scss|html|vue|svelte|sh)\b/g;

export function splitRequirements(request: string): string[] {
	const listed = request.split('\n')
		.map(line => /^\s*(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(\S.*)$/.exec(line)?.[1])
		.filter((item): item is string => !!item);
	if (listed.length >= 2) {
		return listed.slice(0, 12).map(item => clip(item, 160));
	}
	const prose = request.replace(/```[\s\S]*?```/g, ' ').split('\n').filter(line => !/^\s*(?:[{}[\]]|(?:GET|POST|PUT|PATCH|DELETE)\s+\/)/.test(line)).join(' ');
	const sentences = prose.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter(sentence => sentence.length >= 20);
	const asked = sentences.filter(sentence => /\b(?:need|should|must|has to|have to|want|add|fix|make|change|remove|allow|show|keep|support|expect|please|can)\b/i.test(sentence));
	const picked = asked.length >= 2 ? asked : sentences;
	return picked.length >= 2 ? picked.slice(0, 8).map(sentence => clip(sentence, 160)) : [];
}

function overlap(a: string, b: string): number {
	const left = new Set(queryTerms(a, 40));
	const right = new Set(queryTerms(b, 40));
	if (left.size === 0 || right.size === 0) {
		return 0;
	}
	let shared = 0;
	for (const term of left) {
		if (right.has(term)) {
			shared++;
		}
	}
	return shared / Math.min(left.size, right.size);
}

function push<T>(list: T[], item: T, max = MAX_LOG): void {
	list.push(item);
	if (list.length > max) {
		list.shift();
	}
}

export interface ResultHash { path: string; hash: string }

export interface TaskSnapshot {
	request: string;
	corrections: string[];
	requirements: Requirement[];
	steps: Step[];
	findings: Finding[];
	decisions: Decision[];
	edits: EditEntry[];
	checks: CheckEntry[];
	step: number;
	searches?: SearchEntry[];
	reads?: ReadEntry[];
	/** Short final answer of the last finished turn. */
	lastAnswer?: string;
	/** Paths written in the last finished turn. */
	writtenPaths?: string[];
	/** File hashes used to say which earlier results are still valid. */
	resultHashes?: ResultHash[];
	/** Todos left open when a turn finished. */
	leftoverTodos?: string[];
	archived?: TaskSnapshot[];
}

/** What one chat is working on. */
export class TaskState {
	request = '';
	corrections: string[] = [];
	requirements: Requirement[] = [];
	steps: Step[] = [];
	findings: Finding[] = [];
	decisions: Decision[] = [];
	searches: SearchEntry[] = [];
	edits: EditEntry[] = [];
	checks: CheckEntry[] = [];
	questions: string[] = [];
	readonly reads = new ReadLog();
	step = 0;
	/** The latest note of the agent. */
	note = '';
	archived: TaskSnapshot[] = [];
	lastAnswer = '';
	writtenPaths: string[] = [];
	resultHashes: ResultHash[] = [];
	leftoverTodos: string[] = [];

	/** Starts or continues the task with the user's message. */
	begin(message: string): void {
		const text = message.trim();
		this.reads.beginTurn(this.step + 1);
		if (!text) {
			return;
		}
		if (!this.request) {
			this.start(text);
			return;
		}
		if (text === this.request || this.corrections.includes(text)) {
			return;
		}
		const followUp = text.length < 160 || /\b(?:also|instead|again|still|that|this|it|now|continue|same|above|previous|but|and)\b/i.test(text.slice(0, 80));
		if (!followUp && overlap(this.request, text) < 0.15) {
			push(this.archived, { ...this.snapshot(), reads: undefined, searches: undefined, archived: undefined }, 3);
			this.start(text);
			return;
		}
		push(this.corrections, text, 6);
		for (const item of splitRequirements(text)) {
			this.requirements.push({ text: redactSecrets(item), status: 'open' });
		}
		this.requirements = this.requirements.slice(-16);
	}

	private start(text: string): void {
		this.request = text;
		this.corrections = [];
		this.requirements = splitRequirements(text).map(item => ({ text: redactSecrets(item), status: 'open' }));
		this.steps = [];
		this.findings = [];
		this.decisions = [];
		this.searches = [];
		this.edits = [];
		this.checks = [];
		this.questions = [];
		this.note = '';
		this.lastAnswer = '';
		this.writtenPaths = [];
		this.resultHashes = [];
		this.leftoverTodos = [];
	}

	/** Takes the requirements the server extracted, when the prompt holds them. */
	adoptRequirements(prompt: string): void {
		const at = prompt.indexOf('# Requirements the server extracted');
		if (at < 0 || this.requirements.some(item => item.status !== 'open')) {
			return;
		}
		const block = prompt.slice(at, at + 4_000);
		const criteria = /Acceptance criteria:\n((?:- .*(?:\n|$))+)/.exec(block)?.[1];
		if (criteria) {
			this.requirements = criteria.trim().split('\n').map(line => ({ text: clip(redactSecrets(line.slice(2)), 160), status: 'open' as const }));
		}
	}

	nextStep(): number {
		return ++this.step;
	}

	get currentStep(): Step | undefined {
		return this.steps.find(item => /progress|active|doing/i.test(item.status))
			?? this.steps.find(item => !/complete|done|cancel|skip/i.test(item.status));
	}

	setSteps(input: unknown): void {
		const record = asRecord(input);
		const list = record.todoList ?? record.todos ?? record.items;
		if (!Array.isArray(list)) {
			return;
		}
		this.steps = list.flatMap(item => {
			const row = asRecord(item);
			const text = str(row.content) ?? str(row.title);
			return text ? [{ id: String(row.id ?? ''), text: clip(text, 160), status: String(row.status ?? '') }] : [];
		}).slice(0, 30);
		for (const requirement of this.requirements) {
			const match = this.steps.find(step => overlap(step.text, requirement.text) >= 0.5);
			if (match) {
				requirement.status = /complete|done/i.test(match.status) ? 'done' : /cancel|skip/i.test(match.status) ? 'dropped' : 'open';
			}
		}
	}

	addFinding(finding: Omit<Finding, 'step'>): void {
		const text = clip(redactSecrets(finding.text), FINDING_CHARS);
		if (!text || !finding.path) {
			return;
		}
		if (PLAN_OR_GUESS.test(text) || QUESTION.test(text)) {
			return;
		}
		this.findings = this.findings.filter(known => {
			if (known.text === text) {
				return false;
			}
			const samePlace = known.path !== undefined && known.path === finding.path && known.symbol !== undefined && known.symbol === finding.symbol;
			return !(samePlace && overlap(known.text, text) >= 0.4);
		});
		push(this.findings, { ...finding, text, step: this.step }, MAX_FINDINGS);
	}

	addDecision(text: string, path?: string): void {
		const clean = clip(redactSecrets(text), FINDING_CHARS);
		if (clean && !this.decisions.some(known => known.text === clean)) {
			push(this.decisions, { text: clean, path, step: this.step }, 12);
		}
	}

	/**
	 * Saves conclusions, decisions and open questions from what the agent wrote or thought.
	 * `locate` ties a sentence to a file and range.
	 */
	capture(text: string, locate: (sentence: string) => Omit<Finding, 'text' | 'step'> | undefined): void {
		if (!text.trim()) {
			return;
		}
		const checklist = extractChecklist(text);
		if (checklist.length > 0) {
			this.requirements = checklist.slice(0, 16).map(item => ({ text: clip(item.text, 160), status: item.done ? 'done' : 'open' }));
		}
		const prose = text.replace(/```[\s\S]*?```/g, ' ');
		const sentences = prose.split(/\n+|(?<=[.!?])\s+(?=[A-Z`])/).map(item => item.replace(/^[\s>*#-]+/, '').trim()).filter(item => item.length >= 25 && item.length <= 400);
		let saved = 0;
		for (const sentence of sentences.reverse()) {
			if (saved >= MAX_PER_STEP) {
				break;
			}
			const place = locate(sentence);
			if (DECISION.test(sentence) && (place || identifiers(sentence).length > 0)) {
				this.addDecision(sentence, place?.path);
				saved++;
			} else if (QUESTION.test(sentence) || sentence.endsWith('?')) {
				if (place) {
					push(this.questions, clip(sentence, 160), 4);
				}
			} else if (CONCLUSION.test(sentence) && !PLAN_OR_GUESS.test(sentence)) {
				const named = pathsIn(sentence)[0];
				const path = place?.path ?? named;
				if (path) {
					this.addFinding({ ...place, path, text: sentence });
					saved++;
				}
			}
		}
		const last = sentences[0];
		if (last) {
			this.note = clip(last, 200);
		}
	}

	/** Marks findings stale whose lines changed. */
	refreshFindings(path: string, lines: readonly string[] | undefined): void {
		for (const finding of this.findings) {
			if (finding.path !== path || !finding.hash) {
				continue;
			}
			finding.stale = !lines || findingHash(lines, finding.range) !== finding.hash;
		}
	}

	findingsFor(path: string): Finding[] {
		return this.findings.filter(finding => finding.path === path && !finding.stale);
	}

	addSearch(entry: Omit<SearchEntry, 'step'>): void {
		push(this.searches, { ...entry, step: this.step }, 20);
	}

	/** Lines that recent searches found in a file. */
	anchors(path: string): number[] {
		return this.searches.slice(-4).flatMap(search => search.hits.filter(hit => hit.path === path).map(hit => hit.line)).slice(0, 6);
	}

	addEdit(entry: Omit<EditEntry, 'step'>): void {
		push(this.edits, { ...entry, diff: redactSecrets(entry.diff).slice(0, 600), step: this.step }, MAX_LOG);
	}

	addCheck(entry: Omit<CheckEntry, 'step'>): void {
		push(this.checks, { ...entry, command: clip(redactSecrets(entry.command), 160), errors: entry.errors.slice(0, 5).map(line => clip(redactSecrets(line), 200)), step: this.step }, 10);
	}

	get lastCheck(): CheckEntry | undefined {
		return this.checks.at(-1);
	}

	/** The text used to choose relevant code. */
	query(): string {
		const parts = [
			this.currentStep?.text,
			this.note,
			...this.requirements.filter(item => item.status === 'open').slice(0, 4).map(item => item.text),
			this.corrections.at(-1),
			this.request.slice(0, 600),
		];
		return parts.filter(Boolean).join('\n');
	}

	/** Files the task uses, most relevant first. */
	taskPaths(limit = 12): string[] {
		const out: string[] = [];
		const add = (path: string | undefined) => {
			if (path && !out.includes(path) && out.length < limit) {
				out.push(path);
			}
		};
		[...this.edits].reverse().slice(0, 5).forEach(edit => add(edit.path));
		this.reads.recentPaths(5).forEach(add);
		[...this.findings].reverse().slice(0, 8).forEach(finding => add(finding.path));
		[...new Set(this.reads.all.filter(entry => entry.callId).map(entry => entry.path))].slice(0, 6).forEach(add);
		this.reads.recentPaths(12).forEach(add);
		return out;
	}

	/** Enough is known to rebuild the prompt without asking the model. */
	get usable(): boolean {
		return this.request.length > 0 && (this.reads.all.length > 0 || this.edits.length > 0 || this.findings.length > 0 || this.steps.length > 0);
	}

	render(maxChars = 8000): string {
		const lines: string[] = [];
		const open = this.requirements.filter(item => item.status === 'open');
		const done = this.requirements.filter(item => item.status === 'done');
		if (open.length > 0) {
			lines.push(`Open: ${open.map((item, index) => `${index + 1}) ${item.text}`).join(' ')}`);
		}
		if (done.length > 0) {
			lines.push(`Done: ${done.map(item => item.text).join('; ')}`);
		}
		const now = this.currentStep;
		if (now) {
			lines.push(`Now: ${now.text}`);
			const later = this.steps.filter(step => step !== now && !/complete|done|cancel|skip/i.test(step.status)).slice(0, 6);
			if (later.length > 0) {
				lines.push(`Later: ${later.map(step => step.text).join('; ')}`);
			}
		}
		const known = this.findings.filter(item => !item.stale).slice(-14);
		if (known.length > 0) {
			lines.push('Known:');
			for (const item of known) {
				const where = [item.path, item.symbol, item.range ? rangeText([item.range]) : ''].filter(Boolean).join(' ');
				lines.push(`- ${where ? `${where}: ` : ''}${item.text}`);
			}
		}
		const stale = this.findings.filter(item => item.stale).slice(-3);
		if (stale.length > 0) {
			lines.push(`Changed since noted: ${stale.map(item => item.path).join(', ')}`);
		}
		if (this.decisions.length > 0) {
			lines.push('Decided:');
			this.decisions.slice(-5).forEach(item => lines.push(`- ${item.text}`));
		}
		const examined = [...new Set(this.reads.all.filter(entry => entry.callId).map(entry => entry.path))];
		if (examined.length > 0 && maxChars > 2_000) {
			lines.push(`Already examined: ${examined.slice(0, 16).join(', ')}${examined.length > 16 ? ` and ${examined.length - 16} more` : ''}`);
		}
		if (this.edits.length > 0) {
			const byFile = new Map<string, LineRange[]>();
			for (const edit of this.edits) {
				const ranges = byFile.get(edit.path) ?? [];
				if (edit.range) {
					ranges.push(edit.range);
				}
				byFile.set(edit.path, ranges);
			}
			lines.push(`Changed: ${[...byFile].map(([path, ranges]) => ranges.length ? `${path} ${rangeText(ranges)}` : path).join('; ')}`);
		}
		const check = this.lastCheck;
		if (check) {
			lines.push(`Last check: ${check.command} ${check.passed ? 'passed' : 'failed'}${check.errors.length ? `: ${check.errors.slice(0, 3).join(' | ')}` : ''}`);
		}
		if (this.questions.length > 0) {
			lines.push(`Still to find out: ${this.questions.at(-1)}`);
		}
		const text = lines.join('\n');
		return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
	}

	/** The few lines worth repeating after every step. */
	brief(): string {
		const lines: string[] = [];
		const now = this.currentStep;
		if (now) {
			lines.push(`Now: ${now.text}`);
		}
		for (const item of this.findings.filter(finding => !finding.stale).slice(-4)) {
			lines.push(`- ${[item.path, item.symbol].filter(Boolean).join(' ')}${item.path ? ': ' : ''}${item.text}`);
		}
		const decision = this.decisions.at(-1);
		if (decision) {
			lines.push(`Decided: ${decision.text}`);
		}
		const changed = [...new Set(this.edits.map(edit => edit.path))];
		if (changed.length > 0) {
			lines.push(`Changed: ${changed.slice(-6).join(', ')}`);
		}
		const check = this.lastCheck;
		if (check) {
			lines.push(`Last check: ${clip(check.command, 80)} ${check.passed ? 'passed' : 'failed'}`);
		}
		return lines.join('\n');
	}

	snapshot(): TaskSnapshot {
		return {
			request: this.request,
			corrections: [...this.corrections],
			requirements: [...this.requirements],
			steps: [...this.steps],
			findings: [...this.findings],
			decisions: [...this.decisions],
			edits: [...this.edits],
			checks: [...this.checks],
			step: this.step,
			searches: [...this.searches],
			reads: this.reads.all.filter(entry => entry.callId !== undefined),
			lastAnswer: this.lastAnswer || undefined,
			writtenPaths: this.writtenPaths.length > 0 ? [...this.writtenPaths] : undefined,
			resultHashes: this.resultHashes.length > 0 ? [...this.resultHashes] : undefined,
			leftoverTodos: this.leftoverTodos.length > 0 ? [...this.leftoverTodos] : undefined,
			archived: this.archived.length > 0 ? this.archived.map(item => ({ ...item, archived: undefined })) : undefined,
		};
	}

	restore(snapshot: Partial<TaskSnapshot>): void {
		if (typeof snapshot.request !== 'string' || this.request) {
			return;
		}
		const list = <T>(value: T[] | undefined): T[] => Array.isArray(value) ? value : [];
		this.request = snapshot.request;
		this.corrections = list(snapshot.corrections);
		this.requirements = list(snapshot.requirements);
		this.steps = list(snapshot.steps);
		this.findings = list(snapshot.findings);
		this.decisions = list(snapshot.decisions);
		this.edits = list(snapshot.edits);
		this.checks = list(snapshot.checks);
		this.step = typeof snapshot.step === 'number' ? snapshot.step : 0;
		this.searches = list(snapshot.searches);
		this.reads.restore(snapshot.reads);
		this.lastAnswer = typeof snapshot.lastAnswer === 'string' ? snapshot.lastAnswer : '';
		this.writtenPaths = list(snapshot.writtenPaths).filter((item): item is string => typeof item === 'string');
		this.resultHashes = list(snapshot.resultHashes).filter(item => item && typeof item.path === 'string' && typeof item.hash === 'string');
		this.leftoverTodos = list(snapshot.leftoverTodos).filter((item): item is string => typeof item === 'string');
		this.archived = list(snapshot.archived).filter(item => item && typeof item === 'object') as TaskSnapshot[];
	}

	/** Saves a short final answer and the files this turn wrote. */
	recordTurnEnd(answer: string, written: readonly string[], hashes: readonly ResultHash[] = []): void {
		const clean = clip(redactSecrets(answer.replace(/\s+/g, ' ').trim()), ANSWER_CHARS);
		if (clean) {
			this.lastAnswer = clean;
		}
		this.writtenPaths = [...new Set(written.filter(Boolean))].slice(0, 20);
		this.resultHashes = hashes.filter(item => item.path && item.hash).slice(0, 20);
	}

	/** Marks open todos leftover after a finished turn. Cancelled or failed turns keep them open. */
	markLeftoverTodos(kind: 'end' | 'abort' | 'error'): string[] {
		if (kind !== 'end') {
			return [];
		}
		const open = this.steps.filter(step => !/complete|done|cancel|skip|leftover/i.test(step.status));
		for (const step of open) {
			step.status = 'leftover';
		}
		this.leftoverTodos = open.map(step => step.text);
		return this.leftoverTodos;
	}

	/** The last answer to carry into the next turn, including one saved when the task was archived. */
	carryAnswer(): { answer: string; written: string[]; hashes: ResultHash[]; leftover: string[] } {
		if (this.lastAnswer || this.writtenPaths.length > 0 || this.leftoverTodos.length > 0) {
			return { answer: this.lastAnswer, written: this.writtenPaths, hashes: this.resultHashes, leftover: this.leftoverTodos };
		}
		const archived = [...this.archived].reverse().find(item => item.lastAnswer || (item.writtenPaths?.length ?? 0) > 0 || (item.leftoverTodos?.length ?? 0) > 0);
		return {
			answer: archived?.lastAnswer ?? '',
			written: archived?.writtenPaths ?? [],
			hashes: archived?.resultHashes ?? [],
			leftover: archived?.leftoverTodos ?? [],
		};
	}

	get bytes(): number {
		const state = { ...this.snapshot(), reads: undefined, searches: undefined };
		return textBytes(JSON.stringify(state)) + this.reads.bytes + this.searches.length * 400;
	}

	/** Frees what can be found again. The request, open requirements, decisions and edits stay. */
	trim(): void {
		this.reads.trim();
		this.searches = this.searches.slice(-5);
		this.archived = [];
		this.findings = this.findings.filter(item => !item.stale).slice(-20);
	}
}

export function findingHash(lines: readonly string[], range: LineRange | undefined): string {
	return hashText(range ? span(lines, range[0], range[1]) : lines.join('\n'));
}

export function pathsIn(text: string): string[] {
	return [...new Set(text.match(PATH) ?? [])];
}

/** Error lines of a check's output. */
export function errorLines(output: string): string[] {
	return output.split('\n').filter(line => /\b(?:error|failed|failure|FAIL|exception|Traceback|AssertionError|not ok)\b|✖|✗/i.test(line)).slice(0, 8);
}
