/**
 * Notices a model that goes in circles: inside one reply, and over the steps of one turn.
 * Pure on purpose, so the editor can use it for every agent and a plain unit test covers it.
 */
import { toolCallSignature } from './loop-detection.ts';
import { NO_PROGRESS_NOTE } from './work-habits.ts';

/** The third time the same thing comes back is a loop. */
export const REPEAT_LIMIT = 3;
/** So often the model is told about it. After that the turn ends. */
export const REPEAT_WARNINGS = 3;

export type ReplyPart = 'thinking' | 'text' | 'tool input';

interface Limits {
	/** How often a block must stand back to back. */
	readonly times: number;
	/** How long all repeats together must be. A short line said three times is not a loop yet. */
	readonly span: number;
}

const PROSE: Limits = { times: REPEAT_LIMIT, span: 200 };
/** Code and tables repeat lines for good reasons. */
const CODE: Limits = { times: 6, span: 1_200 };
/** The content of a file. Test data and icons repeat a lot. */
const TOOL_INPUT: Limits = { times: 10, span: 3_000 };

const CHECK_EVERY = 100;
const LOOK_BACK = 12_000;
/** A block without words is a line, a table border or data. */
const MIN_LETTERS = 12;
const MIN_SENTENCE = 50;
/** Sentences that came back three times, not back to back, count from this many characters on. */
const SCATTERED = { thinking: 240, text: 400 };

/** Watches one kind of output of one reply. */
export class ReplyWatch {
	private text = '';
	private checkedAt = 0;
	private sentenceStart = 0;
	private readonly sentences = new Map<string, number>();
	private scattered = 0;
	private readonly part: ReplyPart;

	constructor(part: ReplyPart) {
		this.part = part;
	}

	/** The repeated piece as soon as this part of the reply is a loop, otherwise undefined. `keep` is the text before the repeats. */
	push(delta: string): { readonly piece: string; readonly keep: string } | undefined {
		this.text += delta;
		if (this.text.length - this.checkedAt < CHECK_EVERY) {
			return undefined;
		}
		this.checkedAt = this.text.length;
		const inCode = this.part === 'text' && (this.text.match(/^\s*```/gm)?.length ?? 0) % 2 === 1;
		const limits = this.part === 'tool input' ? TOOL_INPUT : inCode ? CODE : PROSE;
		const block = repeatedBlock(this.text.slice(-LOOK_BACK), limits);
		if (block) {
			return { piece: block.piece.trim(), keep: this.text.slice(0, this.text.length - block.span + block.piece.length) };
		}
		return this.part === 'tool input' || inCode ? undefined : this.scatteredRepeat(SCATTERED[this.part]);
	}

	/** The model writes other words in between, but comes back to the same sentences. */
	private scatteredRepeat(limit: number): { piece: string; keep: string } | undefined {
		const end = this.text.lastIndexOf('\n');
		const stop = Math.max(end, this.text.lastIndexOf('. ')) + 1;
		if (stop <= this.sentenceStart) {
			return undefined;
		}
		const fresh = this.text.slice(this.sentenceStart, stop);
		this.sentenceStart = stop;
		for (const raw of fresh.split(/\n|(?<=[.!?])\s/)) {
			const sentence = raw.replace(/\s+/g, ' ').trim();
			if (sentence.length < MIN_SENTENCE || letters(sentence) < MIN_LETTERS || sentence.startsWith('|')) {
				continue;
			}
			const seen = (this.sentences.get(sentence) ?? 0) + 1;
			this.sentences.set(sentence, seen);
			if (seen >= REPEAT_LIMIT) {
				this.scattered += sentence.length;
			}
			if (this.scattered >= limit) {
				return { piece: sentence, keep: this.text };
			}
		}
		return undefined;
	}
}

function letters(text: string): number {
	return text.match(/\p{L}/gu)?.length ?? 0;
}

/** The block that fills the end of `text` several times in a row. Linear: the prefix function of the reversed text gives the period. */
function repeatedBlock(text: string, limits: Limits): { piece: string; span: number } | undefined {
	const size = text.length;
	const at = (index: number) => text.charCodeAt(size - 1 - index);
	const border = new Int32Array(size);
	let found: { piece: string; span: number } | undefined;
	for (let index = 1, match = 0; index < size; index++) {
		while (match > 0 && at(index) !== at(match)) {
			match = border[match - 1];
		}
		if (at(index) === at(match)) {
			match++;
		}
		border[index] = match;
		const span = index + 1;
		const period = span - match;
		if (match > 0 && span >= period * limits.times && span >= limits.span) {
			const piece = text.slice(size - period);
			if (letters(piece) >= MIN_LETTERS) {
				found = { piece, span };
			}
		}
	}
	return found;
}

export interface TurnStep {
	readonly text: string;
	readonly thinking: string;
	readonly calls: readonly { readonly name: string; readonly input: unknown; readonly result: string }[];
}

const EDITS = /edit|replace|patch|insert|create|write/i;
/** Asking again is how these are used. */
const WAITS = /await|wait|sleep|poll|status|(?:terminal|bash|shell|agent|task)_?(?:last_?)?output|(?:read|get)_?(?:bash|shell|terminal|agent|task)|last_command|todo|read_cached/i;
const LAST_STEPS = 16;

/** How often the last step was already done in this turn, itself included, and what it was. */
export function repeatedStep(steps: readonly TurnStep[]): { readonly times: number; readonly what: string; readonly edit: boolean } | undefined {
	const last = steps.at(-1);
	if (!last) {
		return undefined;
	}
	const recent = steps.slice(-LAST_STEPS);
	const count = (same: (step: TurnStep) => boolean) => recent.filter(same).length;
	let best: { times: number; what: string; edit: boolean } | undefined;
	const offer = (times: number, what: string, edit = false) => {
		if (times >= REPEAT_LIMIT && times > (best?.times ?? 0)) {
			best = { times, what, edit };
		}
	};
	for (const call of last.calls) {
		if (WAITS.test(call.name)) {
			continue;
		}
		const signature = toolCallSignature(call.input);
		const edit = EDITS.test(call.name);
		const result = plain(call.result);
		// An edit that is sent again is a loop whatever it returned. Another call only when it also told nothing new.
		offer(count(step => step.calls.some(other => other.name === call.name && toolCallSignature(other.input) === signature && (edit || plain(other.result) === result))), `${call.name} ${clip(signature)}`, edit);
	}
	if (last.calls.every(call => !WAITS.test(call.name))) {
		offer(count(step => alike(step.text, last.text, 12)), `"${clip(last.text)}"`);
		offer(count(step => alike(step.thinking, last.thinking, 25)), 'the same thinking');
	}
	return best;
}

/** Durations and ids differ between two runs that say the same, and so does our own note under a result. */
function plain(text: string): string {
	return text.replace(NO_PROGRESS_NOTE, '').replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b|\b(?:pid|id)[ =:]\S+/gi, '').replace(/\s+/g, ' ').trim();
}

function words(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}_./-]+/gu) ?? [];
}

/** Nearly the same words. Short lines such as "Now the next file." do not count. */
function alike(a: string, b: string, least: number): boolean {
	const left = words(a), right = words(b);
	if (left.length < least || right.length < least) {
		return false;
	}
	const one = new Set(left), two = new Set(right);
	const shared = [...one].filter(word => two.has(word)).length;
	return shared / (one.size + two.size - shared) >= 0.85;
}

function clip(text: string, size = 160): string {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > size ? `${line.slice(0, size)}…` : line;
}

const MOVE_ON = 'Decide with what you already know: take one different next step, or give the user the answer. If something blocks you, say in one or two sentences what it is.';

export function replyLoopNudge(part: ReplyPart, piece: string): string {
	return `Your reply was stopped because its ${part} repeated the same passage again and again: "${clip(piece)}". Do not go through it again. ${MOVE_ON}`;
}

export function stepLoopNudge(repeat: { readonly times: number; readonly what: string; readonly edit: boolean }): string {
	const hint = repeat.edit ? ' Read the current content of the file first, then make a different edit, or leave it if the change is already there.' : '';
	return `You have done the same step ${repeat.times} times in this turn, and it brought nothing new: ${repeat.what}. Do not do it again.${hint} ${MOVE_ON}`;
}

/** Shown to the user when the warnings did not help. */
export function loopStopMessage(what: string): string {
	return `I stopped here because the model kept repeating itself (${what}), also after it was told about it. Nothing more was changed. Try again with a smaller or more exact request.`;
}
