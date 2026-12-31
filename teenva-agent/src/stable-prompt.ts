/**
 * Keeps the start of the prompt unchanged within a turn, so the model server can reuse what it already processed.
 * The editor uses this. The standalone runtime does not.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { CoderRole } from './chat-selection.ts';
import { redactSecrets } from './secrets.ts';

export const TURN_CONTEXT_TAG = 'turnContext';
export const LOOP_NOTE_TAG = 'loopNote';
export const TURN_CONTEXT_INTRO = 'Background the editor gathered for the request below. It is not part of what the user wrote.';
export const TURN_UPDATE_HEADER = '[Update for this turn]';

/** Longest note about a changed system prompt. */
export const SYSTEM_UPDATE_CHARS = 1_500;
/** Most notes about a changed system prompt in one turn. */
export const MAX_SYSTEM_UPDATES = 3;
/** Longest piece of late retrieved code. */
export const LATE_RETRIEVAL_CHARS = 6_000;
/** Longest piece of other late per-turn text. */
export const LATE_TEXT_CHARS = 3_000;

// ---------------------------------------------------------------------------------------------
// Request metadata
// ---------------------------------------------------------------------------------------------

export interface CoderTurn {
	readonly id: string;
	readonly role: CoderRole;
}

export function newCoderTurn(role: CoderRole): CoderTurn {
	return { id: randomUUID(), role };
}

/** The keys that carry a turn from the loop to the endpoint. */
export function coderTurnMetadata(turn: CoderTurn): { teenvaTurnId: string; teenvaRole: CoderRole } {
	return { teenvaTurnId: turn.id, teenvaRole: turn.role };
}

// ---------------------------------------------------------------------------------------------
// Marked blocks
// ---------------------------------------------------------------------------------------------

const RESERVED_TAG = /<(\/?)(turnContext|loopNote|userRequest|user_query|specializedRequest|user_input)\b/gi;

/** Text inside a block cannot end the block or pass as the user's request. */
function defuse(text: string): string {
	return text.replace(RESERVED_TAG, '&lt;$1$2');
}

export function turnContextBody(parts: readonly (string | undefined)[]): string {
	const kept = parts.map(part => (part ?? '').trim()).filter(part => part.length > 0);
	return kept.length ? defuse([TURN_CONTEXT_INTRO, ...kept].join('\n\n')) : '';
}

export function wrapTurnContext(body: string): string {
	return body ? `<${TURN_CONTEXT_TAG}>\n${body}\n</${TURN_CONTEXT_TAG}>` : '';
}

export function markLoopNote(text: string): string {
	return isLoopNote(text) ? text : `<${LOOP_NOTE_TAG}>\n${defuse(text.trim())}\n</${LOOP_NOTE_TAG}>`;
}

export function isLoopNote(text: string): boolean {
	const value = text.trim();
	return value.startsWith(`<${LOOP_NOTE_TAG}>`) && value.endsWith(`</${LOOP_NOTE_TAG}>`);
}

/** Splits off the notes of the loop. `pending` are the ones at the end, which the model has not answered yet. */
export function withoutLoopNotes<T extends { readonly role: string; readonly content: string }>(messages: T[]): { readonly rest: T[]; readonly pending: T[] } {
	const isNote = (message: T) => message.role === 'user' && isLoopNote(message.content);
	if (!messages.some(isNote)) {
		return { rest: messages, pending: [] };
	}
	let end = messages.length;
	while (end > 0 && isNote(messages[end - 1])) {
		end--;
	}
	return { rest: messages.filter(message => !isNote(message)), pending: messages.slice(end) };
}

const QUERY_OPEN = /<(?:userRequest|user_query|specializedRequest|user_input)\b/;

/** Where the block stands. Only a block before the request counts, so text the user typed is left alone. */
function turnContextSpan(text: string): { start: number; inner: number; innerEnd: number; end: number } | undefined {
	const open = `<${TURN_CONTEXT_TAG}>`;
	const close = `</${TURN_CONTEXT_TAG}>`;
	const start = text.indexOf(open);
	if (start < 0) {
		return undefined;
	}
	const query = QUERY_OPEN.exec(text);
	if (query && query.index < start) {
		return undefined;
	}
	const innerEnd = text.indexOf(close, start + open.length);
	return innerEnd < 0 ? undefined : { start, inner: start + open.length, innerEnd, end: innerEnd + close.length };
}

export function turnContextIn(text: string): string {
	const span = turnContextSpan(text);
	return span ? text.slice(span.inner, span.innerEnd).trim() : '';
}

export function withoutTurnContext(text: string): string {
	const span = turnContextSpan(text);
	if (!span) {
		return text;
	}
	const rest = text.slice(span.end).replace(/^\n/, '');
	return text.slice(0, span.start) + rest;
}

/** Puts the block before the request of a message, or in front of an untagged message. */
export function withTurnContext(text: string, body: string): string {
	if (!body || turnContextSpan(text)) {
		return text;
	}
	const at = QUERY_OPEN.exec(text)?.index ?? 0;
	return `${text.slice(0, at)}${wrapTurnContext(body)}\n${text.slice(at)}`;
}

// ---------------------------------------------------------------------------------------------
// Per-turn text
// ---------------------------------------------------------------------------------------------

function cut(text: string, max: number): string {
	const value = text.trim();
	if (value.length <= max) {
		return value;
	}
	const head = value.slice(0, max);
	const line = head.lastIndexOf('\n');
	return `${line > max / 2 ? head.slice(0, line) : head}\n…(shortened)`;
}

export type LateText = (pending: Promise<string>, maxChars?: number) => void;

/** The per-turn text of one turn: built once, with whatever arrives later kept for a note. */
export class TurnContext {
	private pending: Promise<string> | undefined;
	private built = '';
	private readonly late: string[] = [];
	private readonly delivered: string[] = [];

	get body(): string {
		return this.built;
	}

	/** Every late text that was handed out. */
	get lateText(): string {
		return this.delivered.join('\n\n');
	}

	build(load: (late: LateText) => Promise<readonly (string | undefined)[]>): Promise<string> {
		this.pending ??= (async () => {
			try {
				this.built = turnContextBody(await load((pending, maxChars = LATE_TEXT_CHARS) => this.expect(pending, maxChars)));
			} catch {
				this.built = '';
			}
			return this.built;
		})();
		return this.pending;
	}

	/** Uses a block that was rendered before, for example when a turn is resumed. */
	adopt(body: string): void {
		if (!this.pending) {
			this.built = body;
			this.pending = Promise.resolve(body);
		}
	}

	expect(pending: Promise<string>, maxChars = LATE_TEXT_CHARS): void {
		pending.then(text => {
			if (text.trim()) {
				this.late.push(defuse(cut(text, maxChars)));
			}
		}, () => undefined);
	}

	get hasLate(): boolean {
		return this.late.length > 0;
	}

	takeLate(): string {
		const text = this.late.splice(0).join('\n\n');
		if (text) {
			this.delivered.push(text);
		}
		return text;
	}
}

// ---------------------------------------------------------------------------------------------
// Blocks of the system prompt
// ---------------------------------------------------------------------------------------------

const KNOWN_HEADINGS = new Set([
	'workspace boundary', 'working style', 'doing it right', 'delegating', 'working memory', 'ui work', 'priority', 'rules',
	'repository', 'skills', 'memories', 'workspace now', 'agent mode', 'ask mode', 'plan mode', 'debug mode', 'autopilot',
	'relevant code (retrieved from the index)', 'requirements the server extracted', 'unfinished plan from a previous session',
]);
const KNOWN_SUBHEADINGS = new Set(['engineering rules (teenva knowledge)']);
const KNOWN_STARTS = ['rules that apply to this task (teenva knowledge)'];
const MAP_SECTIONS = /^(Tree|Architecture|Languages by file count|Config \/ env awareness|Manifests|Design system|README \(first screen\)|AGENTS\.md \(excerpt[^)]*\)):|^Lockfiles \(names only\):/;

export interface PromptBlock {
	readonly name: string;
	readonly text: string;
}

function slug(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'text';
}

const KNOWN_TAGS = new Set(['instructions', 'toolUseInstructions', 'editFileInstructions', 'outputFormatting', 'memoryInstructions', 'modeInstructions', 'skills', 'agents', 'models',
	'applyPatchInstructions', 'replaceStringInstructions', 'codeSearchInstructions', 'notebookInstructions', 'notebookFormatInstructions',
	'communicationGuidelines', 'communicationStyle', 'fileLinkification', 'operationalSafety', 'toolPreferences',
]);

function headingOf(line: string): string | undefined {
	const heading = /^(#{1,2}) (.+?)\s*$/.exec(line);
	if (heading) {
		const known = heading[1] === '#' ? KNOWN_HEADINGS : KNOWN_SUBHEADINGS;
		return known.has(heading[2].toLowerCase()) ? slug(heading[2]) : undefined;
	}
	const lower = line.toLowerCase();
	if (KNOWN_STARTS.some(start => lower.startsWith(start))) {
		return 'task-rules';
	}
	const tag = /^<([A-Za-z_][\w-]{0,40})>\s*$/.exec(line);
	return tag && KNOWN_TAGS.has(tag[1]) ? tag[1] : undefined;
}

/**
 * Splits one system message into named blocks. Headings inside rules or a README stay inside their block.
 * Names come from a fixed list, so they can be logged.
 */
export function promptBlocks(text: string, fallback = 'instructions'): PromptBlock[] {
	const blocks: PromptBlock[] = [];
	const lines = text.split('\n');
	let name = fallback;
	let current: string[] = [];
	let inside: string | undefined;
	let top = '';
	const flush = () => {
		const body = current.join('\n');
		if (body.trim()) {
			blocks.push({ name, text: body });
		}
		current = [];
	};
	for (const line of lines) {
		const tag = /^<([A-Za-z_][\w-]{0,40})/.exec(line)?.[1];
		const found = inside && !line.startsWith('#') ? undefined : headingOf(line);
		const section = top === 'repository' ? MAP_SECTIONS.exec(line) : null;
		if (found) {
			flush();
			name = top = found;
			inside = tag && text.includes(`</${tag}>`) ? tag : undefined;
		} else if (section) {
			flush();
			name = `repository/${slug(section[1] ?? 'lockfiles').replace(/-excerpt.*$/, '')}`;
		} else if (inside && line.trim() === `</${inside}>`) {
			inside = undefined;
		}
		current.push(line);
	}
	flush();
	return blocks;
}

function blockMap(messages: readonly string[]): Map<string, string> {
	const map = new Map<string, string>();
	messages.forEach((message, index) => {
		for (const block of promptBlocks(message, index === 0 ? 'instructions' : `system-${index + 1}`)) {
			let key = block.name;
			for (let n = 2; map.has(key); n++) {
				key = `${block.name}#${n}`;
			}
			map.set(key, block.text.trim());
		}
	});
	return map;
}

/** Names of the blocks that differ between two system prompts. */
export function changedBlocks(before: readonly string[], after: readonly string[]): string[] {
	const left = blockMap(before);
	const right = blockMap(after);
	const names = [...new Set([...left.keys(), ...right.keys()])];
	const changed = names.filter(name => left.get(name) !== right.get(name));
	if (changed.length === 0 && before.join('\n') !== after.join('\n')) {
		return ['layout'];
	}
	return changed;
}

/** The lines that are new or gone in each changed block. */
export function systemUpdateNote(before: readonly string[], after: readonly string[], max = SYSTEM_UPDATE_CHARS): string {
	const left = blockMap(before);
	const right = blockMap(after);
	const parts: string[] = [];
	for (const name of changedBlocks(before, after)) {
		const old = (left.get(name) ?? '').split('\n');
		const now = (right.get(name) ?? '').split('\n');
		const had = new Set(old);
		const has = new Set(now);
		const lines = [
			...now.filter(line => line.trim() && !had.has(line)).map(line => `+ ${line}`),
			...old.filter(line => line.trim() && !has.has(line)).map(line => `- ${line}`),
		];
		if (lines.length) {
			parts.push(`${name}:\n${cut(lines.join('\n'), Math.floor(max / 2))}`);
		}
	}
	return parts.length ? defuse(cut(`The instructions at the start changed during this turn (+ new, - removed):\n${parts.join('\n')}`, max)) : '';
}

/** Holds the system prompt of the first request and reports later changes once. */
export class FrozenSystem<T> {
	private frozen: readonly T[] | undefined;
	private seen: string[] = [];
	private updates = 0;
	private readonly text: (message: T) => string;

	constructor(text: (message: T) => string) {
		this.text = text;
	}

	/** The system messages to send, and a note when they would have changed. */
	hold(messages: readonly T[], canNote: boolean): { readonly messages: readonly T[]; readonly note: string; readonly changed: readonly string[] } {
		if (!this.frozen) {
			if (messages.length) {
				this.frozen = messages;
				this.seen = messages.map(this.text);
			}
			return { messages, note: '', changed: [] };
		}
		const now = messages.map(this.text);
		if (!canNote || !now.length || now.join('\n') === this.seen.join('\n')) {
			return { messages: this.frozen, note: '', changed: [] };
		}
		const changed = changedBlocks(this.seen, now);
		const note = this.updates < MAX_SYSTEM_UPDATES ? systemUpdateNote(this.seen, now) : '';
		this.seen = now;
		if (note) {
			this.updates++;
		}
		return { messages: this.frozen, note, changed };
	}
}

export function turnUpdate(parts: readonly string[]): string {
	const kept = parts.filter(part => part.trim());
	return kept.length ? `${TURN_UPDATE_HEADER}\n${kept.join('\n\n')}` : '';
}

// ---------------------------------------------------------------------------------------------
// Cache log
// ---------------------------------------------------------------------------------------------

export function shortHash(text: string): string {
	return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

export interface SentTool {
	readonly name: string;
	readonly definition: string;
}

export interface SentPrompt {
	readonly system: readonly string[];
	readonly tools: readonly SentTool[];
	/** The conversation after the system prompt, one entry per message. */
	readonly history: readonly { readonly role: string; readonly text: string }[];
	/** Why this request differs on purpose, for example `load_tools` or `compaction`. */
	readonly reasons?: readonly string[];
}

interface Fingerprint {
	readonly system: readonly string[];
	readonly systemHash: string;
	readonly tools: ReadonlyMap<string, string>;
	readonly toolsHash: string;
	readonly history: readonly { readonly role: string; readonly hash: string }[];
}

/** Compares each request of a chat with the one before it. The log line holds hashes and block names only. */
export class PromptCacheLog {
	private readonly last = new Map<string, Fingerprint>();
	private readonly limit: number;

	constructor(limit = 16) {
		this.limit = limit;
	}

	record(key: string, turn: CoderTurn, prompt: SentPrompt): string {
		const now: Fingerprint = {
			system: prompt.system,
			systemHash: shortHash(prompt.system.join('\n')),
			tools: new Map(prompt.tools.map(tool => [tool.name, shortHash(tool.definition)])),
			toolsHash: shortHash(prompt.tools.map(tool => `${tool.name}\n${tool.definition}`).join('\n')),
			history: prompt.history.map(message => ({ role: message.role, hash: shortHash(message.text) })),
		};
		const before = this.last.get(key);
		this.last.delete(key);
		this.last.set(key, now);
		while (this.last.size > this.limit) {
			this.last.delete(this.last.keys().next().value as string);
		}
		const head = `turn=${turn.id.slice(0, 8)} role=${turn.role} system=${now.systemHash} tools=${now.toolsHash}`;
		if (!before) {
			return `${head} cache=first`;
		}
		const changes: string[] = [];
		if (before.systemHash !== now.systemHash) {
			changes.push(`system:${changedBlocks(before.system, now.system).join(',')}`);
		}
		if (before.toolsHash !== now.toolsHash) {
			const added = [...now.tools.keys()].filter(name => !before.tools.has(name)).map(name => `+${name}`);
			const removed = [...before.tools.keys()].filter(name => !now.tools.has(name)).map(name => `-${name}`);
			const edited = [...now.tools.keys()].filter(name => before.tools.has(name) && before.tools.get(name) !== now.tools.get(name)).map(name => `~${name}`);
			changes.push(`tools:${[...added, ...removed, ...edited].slice(0, 12).join(',') || 'order'}`);
		}
		const shared = Math.min(before.history.length, now.history.length);
		for (let index = 0; index < shared; index++) {
			const was = before.history[index];
			const is = prompt.history[index];
			if (was.hash === now.history[index].hash) {
				continue;
			}
			// A note that only stood at the end of the last request costs little.
			const atEnd = before.history.slice(index + 1).every(message => message.role === 'user');
			if (!atEnd) {
				changes.push(`history:${index}/${is.role}`);
			}
			break;
		}
		if (now.history.length < before.history.length && !changes.some(change => change.startsWith('history:'))) {
			changes.push('history:shorter');
		}
		if (!changes.length) {
			return `${head} cache=hit`;
		}
		const why = prompt.reasons?.length ? prompt.reasons.join(',') : 'unexplained';
		return redactSecrets(`${head} cache=miss changed=${changes.join(' ')} reason=${why}`);
	}
}

// ---------------------------------------------------------------------------------------------
// Tools chosen before the first request
// ---------------------------------------------------------------------------------------------

const ANALYSIS = /\b(?:analy[sz](?:e|is|ing)|audit|overview|architecture|understand|explain|explore|review|assess(?:ment)?|document|map)\b[^.?!\n]{0,60}\b(?:project|code ?base|repo(?:sitory)?|app(?:lication)?|system|architecture|backend|frontend|platform|stack)\b|\b(?:project|code ?base|repo(?:sitory)?|system|app(?:lication)?)\s+(?:analysis|overview|audit|architecture|structure|review)\b|\barchitecture\b|\btech(?:nology)? stack\b/i;

const PRELOAD: readonly (readonly [RegExp, readonly string[]])[] = [
	[ANALYSIS, ['repo_intel', 'dependency_graph']],
	[/\b(?:list|show|find|which|what|all|how many)\b[^.?!\n]{0,40}\b(?:routes|endpoints|api endpoints)\b|\b(?:database|db|table) schema\b|\bschema of\b|\b(?:env|environment) (?:vars|variables|keys)\b|\b(?:code quality|dead code|tech(?:nical)? debt)\b|\bsqlite\b|\.(?:sqlite3?|db)\b/i, ['repo_intel']],
	[/\b(?:dependency graph|circular (?:imports?|dependenc(?:y|ies))|import graph|what depends on|who imports|which (?:files|modules) (?:import|use|depend))\b/i, ['dependency_graph']],
	[/\b(?:call graph|call chain|call hierarchy|callers? of|who calls|what calls|which functions call)\b/i, ['call_graph']],
	[/\b(?:uncommitted|unstaged|staged|unpushed|pending|local|my|recent) changes\b|\bchanged files\b|\bgit (?:diff|status)\b|\bwhat (?:did i|have i|has) changed\b|\bcommit message\b|\breview (?:my|the|these|this) (?:changes|diff)\b/i, ['get_changed_files']],
	[/\b(?:create|open|raise|submit|make|draft)\b[^.?!\n]{0,20}\b(?:pull request|merge request|pr)\b/i, ['create_pull_request']],
	[/\b(?:ci|pipeline|github actions?|build checks?|checks?)\b[^.?!\n]{0,20}\b(?:fail(?:s|ed|ing|ure)?|broken|red)\b|\bfail(?:ed|ing)\s+(?:ci|checks?|pipeline|github actions?)\b/i, ['failing_checks']],
	[/\b(?:fail(?:ed|ing)|broken)\s+(?:unit\s+)?tests?\b|\btests?\s+(?:is\s+|are\s+)?(?:fail(?:s|ed|ing|ures?)?)\b/i, ['testFailure']],
	[/\brename\b/i, ['vscode_renameSymbol']],
	[/\b(?:screenshots?|mock-?ups?|wireframes?)\b|\b(?:look at|view|open|check|describe|see)\b[^.?!\n]{0,20}\b(?:image|picture|photo)\b|\.(?:png|jpe?g|gif|webp)\b/i, ['view_image']],
	[/\bocr\b|\b(?:extract|read|copy|get)\b[^.?!\n]{0,15}\btext (?:from|in|out of)\b[^.?!\n]{0,20}\b(?:image|screenshot|picture|photo)\b/i, ['ocr_image']],
	[/\btranscri(?:be|ption)\b|\.(?:mp3|wav|m4a|ogg|flac)\b/i, ['transcribe_audio']],
	[/\b(?:read|say|speak)\b[^.?!\n]{0,20}\b(?:aloud|out loud)\b|\btext[- ]to[- ]speech\b/i, ['speak']],
	[/\b(?:last|previous) (?:terminal )?command\b|\bterminal output\b/i, ['terminal_last_command']],
	[/\b(?:kill|stop|close)\b[^.?!\n]{0,20}\b(?:terminal|dev server|development server)\b/i, ['kill_terminal']],
	[/\b(?:start|run|launch)\b[^.?!\n]{0,20}\b(?:dev server|development server|in the background)\b/i, ['kill_terminal', 'send_to_terminal']],
	[/\b(?:run|execute|start)\b[^.?!\n]{0,20}\b(?:vs ?code|build|workspace) task\b|\btasks\.json\b/i, ['run_task', 'get_task_output']],
	[/\b(?:search|look up|google)\b[^.?!\n]{0,20}\b(?:the web|online|google)\b|\bgoogle (?:it|this|for)\b|\b(?:latest|newest) (?:version|release)\b/i, ['web_search']],
	[/\b(?:delegate|in parallel)\b/i, ['runSubagent']],
	[/\bbest[- ]of[- ]n\b|\b(?:try|compare) (?:several|multiple) (?:approaches|solutions|attempts)\b/i, ['best_of_n']],
];

/** Optional tools that this request clearly needs. */
export function preloadedTools(prompt: string): Set<string> {
	const text = prompt.slice(0, 4_000);
	return new Set(PRELOAD.flatMap(([pattern, tools]) => pattern.test(text) ? tools : []));
}
