/**
 * Deterministic requirements check used when the model is about to finish (4.1.F2).
 *
 * The checklist is guidance: a model that states "what must be true when I am done" tends to build the right
 * thing and to say plainly what it left out. This module cannot judge the quality of a checklist. It checks the
 * cheap facts: for a non-trivial task that changed files, was a checklist stated at all, and does the final
 * answer account for every item. Question-only turns and one-line edits are left alone.
 */

export interface ChecklistItem {
	text: string;
	/** Ticked in a markdown task list, or marked done in the todo list. */
	done: boolean;
}

export interface RequirementsInput {
	/** The user's request for this turn. Without it nothing is checked. */
	prompt?: string;
	/** Number of files changed in this turn. A turn that changed nothing is a question or a plan. */
	changedFiles: number;
	/** Assistant messages of this turn, oldest first. The checklist is looked for here. */
	assistantTexts?: readonly string[];
	/** The session todo list, if the host has one. */
	todos?: ReadonlyArray<{ content: string; status: string }>;
	/** The final answer or `finish` summary. */
	finalText?: string;
}

const WORDS_FOR_NON_TRIVIAL = 15;
const FILES_FOR_NON_TRIVIAL = 2;
const MIN_ITEMS = 2;
/** An item counts as covered when at least this share of its keywords shows up in the answer. */
const COVERAGE = 0.4;

const QUESTION_START = /^\s*(?:what|why|how|where|when|who|which|is|are|does|do|explain|describe|tell me|show me|summari[sz]e|list|walk me through)\b/i;
const WH_QUESTION = /^\s*(?:what|why|how|where|when|who|which)\b/i;
const CHANGE_VERB = /\b(?:add|implement|fix|create|build|refactor|change|update|remove|delete|rename|migrate|write|make|replace|move|extract|convert|support|enable|disable|introduce|integrate|wire|handle|rewrite|optimi[sz]e)\b/i;

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'then', 'than', 'have', 'has', 'been', 'are', 'was', 'were', 'will', 'should', 'must', 'can', 'not', 'any', 'all', 'each', 'its', 'use', 'used', 'using', 'make', 'sure', 'also', 'only', 'does', 'done', 'work', 'works']);

/** True for a request that is a question, an explanation or a tiny edit. Public for tests. */
export function isQuestionOnly(prompt: string): boolean {
	const text = prompt.trim();
	if (!text) {
		return true;
	}
	if (QUESTION_START.test(text) && !CHANGE_VERB.test(text)) {
		return true;
	}
	if (text.endsWith('?')) {
		return WH_QUESTION.test(text) || !CHANGE_VERB.test(text);
	}
	return false;
}

function wordCount(text: string): number {
	return text.trim().split(/\s+/).filter(word => word.length > 0).length;
}

/** Does this turn deserve a requirements checklist? */
export function taskNeedsRequirements(prompt: string | undefined, changedFiles: number): boolean {
	if (prompt === undefined || changedFiles <= 0 || isQuestionOnly(prompt)) {
		return false;
	}
	const enumerated = (prompt.match(/^\s*(?:[-*]|\d+[.)])\s+\S/gm) ?? []).length >= 2;
	return wordCount(prompt) >= WORDS_FOR_NON_TRIVIAL || changedFiles >= FILES_FOR_NON_TRIVIAL || enumerated;
}

const HEADING = /^\s*(?:#{1,6}\s*|\*\*)?\s*(?:requirements?|acceptance criteria|checklist|definition of done|what must be true|goals?)\b[^\n]*$/i;
const LIST_LINE = /^\s*(?:[-*]\s+(?:\[( |x|X)\]\s*)?|\d+[.)]\s+(?:\[( |x|X)\]\s*)?)(\S.*)$/;

/**
 * The checklist stated in one assistant message: a markdown task list, or a list under a heading such as
 * "Requirements". Returns [] when the message has none.
 */
export function extractChecklist(text: string): ChecklistItem[] {
	const lines = text.split('\n');
	const tasks: ChecklistItem[] = [];
	for (const line of lines) {
		const match = /^\s*(?:[-*]|\d+[.)])\s+\[( |x|X)\]\s*(\S.*)$/.exec(line);
		if (match) {
			tasks.push({ text: match[2]!.trim(), done: match[1] !== ' ' });
		}
	}
	if (tasks.length >= MIN_ITEMS) {
		return tasks;
	}
	for (let i = 0; i < lines.length; i++) {
		if (!HEADING.test(lines[i]!)) {
			continue;
		}
		const items: ChecklistItem[] = [];
		for (let j = i + 1; j < lines.length; j++) {
			const line = lines[j]!;
			if (line.trim() === '' && items.length === 0) {
				continue;
			}
			const match = LIST_LINE.exec(line);
			if (!match) {
				if (line.trim() === '' || /^\s{2,}\S/.test(line)) {
					continue;
				}
				break;
			}
			items.push({ text: match[3]!.trim(), done: (match[1] ?? match[2]) !== undefined && (match[1] ?? match[2]) !== ' ' });
		}
		if (items.length >= MIN_ITEMS) {
			return items;
		}
	}
	return [];
}

/** The checklist the turn stated: the newest message that has one, otherwise the todo list. */
export function findRequirements(input: Pick<RequirementsInput, 'assistantTexts' | 'todos'>): ChecklistItem[] {
	const texts = input.assistantTexts ?? [];
	for (let i = texts.length - 1; i >= 0; i--) {
		const items = extractChecklist(texts[i]!);
		if (items.length > 0) {
			return items;
		}
	}
	const todos = input.todos ?? [];
	if (todos.length >= MIN_ITEMS) {
		return todos.map(todo => ({ text: todo.content, done: todo.status === 'done' || todo.status === 'completed' }));
	}
	return [];
}

function keywords(text: string): string[] {
	const words = text.toLowerCase().match(/[a-z][a-z0-9_]{3,}/g) ?? [];
	return [...new Set(words.filter(word => !STOP.has(word)))];
}

/** An item is covered when it is ticked, or when the answer mentions enough of its keywords. */
export function itemCovered(item: ChecklistItem, answer: string): boolean {
	if (item.done) {
		return true;
	}
	const words = keywords(item.text);
	if (words.length === 0) {
		return true;
	}
	const haystack = answer.toLowerCase();
	const hits = words.filter(word => haystack.includes(word.slice(0, Math.max(4, word.length - 2)))).length;
	return hits / words.length >= COVERAGE;
}

/**
 * A message that tells the model what to do before it finishes, or undefined when nothing is wrong.
 * The caller shows it once per turn.
 */
export function requirementsNudge(input: RequirementsInput): string | undefined {
	if (!taskNeedsRequirements(input.prompt, input.changedFiles)) {
		return undefined;
	}
	const items = findRequirements(input);
	if (items.length === 0) {
		return 'Before you finish: you changed several things but never stated the requirements. Write a short checklist now (2 to 6 lines, "- [ ] ..."), one line per thing the user asked for, tick each one you did, and say plainly which you did not do. Then finish with a summary that names each item.';
	}
	// The last assistant message counts as part of the answer unless it is the message that stated the checklist.
	const lastText = (input.assistantTexts ?? []).slice(-1).filter(text => extractChecklist(text).length === 0);
	const answer = `${input.finalText ?? ''}\n${lastText.join('\n')}`;
	const open = items.filter(item => !itemCovered(item, answer));
	if (open.length === 0) {
		return undefined;
	}
	const shown = open.slice(0, 5).map(item => `- ${item.text.slice(0, 120)}`).join('\n');
	return `Before you finish: your final answer does not account for ${open.length} requirement${open.length === 1 ? '' : 's'}:\n${shown}\nFor each one, either say where it is done, or say plainly that it is not done and why. Then finish again.`;
}
