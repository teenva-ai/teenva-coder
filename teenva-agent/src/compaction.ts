import path from 'node:path';
import type { AgentModel, Message, ToolCall } from './types.ts';
import { workspaceSessionsDir } from './workspace-state.ts';

/** Code is denser than prose. Two characters per token matches the API fitter. */
const CHARS_PER_TOKEN = 2;
/** Ollama's real window for this server. A 1M client assumption must not delay compaction. */
export const INPUT_WINDOW = 65_536;
const COMPACT_RATIO = 0.7;
/** Verbatim tail kept beside a summary. Whole tool groups only. */
export const TAIL_TOKENS = 12_000;
export const SMALL_TAIL_TOKENS = 4_000;
/** Newest tool results stay beside a summary up to this size, even above the tail: the model has not seen them yet. */
const FRESH_RESULT_TOKENS = 20_000;
const SUMMARIZER_PROMPT_CHARS = 80_000;
/** A dozen sections need room. The published tuned-prompt baseline is about 5,000 tokens. */
export const SUMMARY_OUTPUT_TOKENS = 5_000;

export const SESSION_SUMMARY_PREFIX = '[Session summary. Not a new request.]';

export const SUMMARY_SYSTEM = `You compress a coding-agent transcript so the same agent can continue.
Write only the sections below. Copy paths, commands, error strings, and user constraints verbatim.
Do not paste file bodies or successful logs. A snippet is allowed only when the next edit needs those exact lines.
For an abandoned approach, keep one line on why it failed.
If a previous session summary is included, merge it. Do not drop its paths, commands, or errors unless a later message supersedes them.

1. Primary request and intent.
2. Key technical concepts.
3. Files and code sections. For each path, why it mattered.
4. Errors and fixes, including a user correction such as "do it differently."
5. Problem solving so far.
6. Every user message that was not a tool result.
7. Pending tasks.
8. Current work, tied to the latest messages.
9. Next step: quote the latest user message. Do not invent a step.
Commands: command — exit — one-line result
Approvals and rejected plans:`;

export function compactionBudget(maxInputTokens: number): number {
	const window = maxInputTokens > 0 && maxInputTokens < INPUT_WINDOW ? maxInputTokens : INPUT_WINDOW;
	return Math.floor(window * COMPACT_RATIO);
}

export function isSessionSummary(message: Message): boolean {
	return message.role === 'user' && message.content.startsWith(SESSION_SUMMARY_PREFIX);
}

export function messageChars(message: Message): number {
	let chars = message.content.length;
	if (message.name) {
		chars += message.name.length;
	}
	if (message.toolCalls && message.toolCalls.length > 0) {
		chars += JSON.stringify(message.toolCalls).length;
	}
	return chars;
}

export function estimateTokens(messages: Message[], system = ''): number {
	const chars = system.length + messages.reduce((sum, message) => sum + messageChars(message), 0);
	return Math.ceil(chars / CHARS_PER_TOKEN);
}

/** What the provider reported for the last request: its prompt token count and how many messages it covered. */
export interface ProviderUsage {
	tokens: number;
	messageCount: number;
}

/**
 * The prompt size to compare with the compaction budget.
 *
 * The character estimate runs about twice the real token count, so on its own it compacts far too early.
 * When the provider reported `prompt_tokens` for the previous request, that count is exact for the
 * messages it covered; only the messages added since are estimated. With no usable report (none yet, or
 * the history was rewritten by a compaction) the estimate is used.
 */
export function contextTokens(messages: Message[], system: string, usage?: ProviderUsage): number {
	if (!usage || !(usage.tokens > 0) || usage.messageCount > messages.length) {
		return estimateTokens(messages, system);
	}
	return Math.ceil(usage.tokens + estimateTokens(messages.slice(usage.messageCount)));
}

/** `/compact` and `compact:` force a summary. "done" or "fold" also drops the verbatim tail. */
export function parseCompactCommand(text: string): { focus: string; fold: boolean } | undefined {
	const match = text.trim().match(/^(?:\/compact|compact:)\s*([\s\S]*)$/i);
	if (!match) {
		return undefined;
	}
	const focus = match[1].trim();
	return { focus, fold: /\b(done|fold)\b/i.test(focus) };
}

/** Path the model can re-read after compaction. Absolute, because the log sits outside the project. */
export function sessionLogRelative(workspaceRoot: string, sessionId: string): string {
	return sessionLogPath(workspaceRoot, sessionId);
}

export function sessionLogPath(workspaceRoot: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(workspaceRoot), `${sessionId}.jsonl`);
}

interface Group {
	messages: Message[];
	tokens: number;
}

function groupMessages(messages: Message[]): Group[] {
	const groups: Group[] = [];
	let index = 0;
	while (index < messages.length) {
		const message = messages[index];
		if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
			const ids = new Set(message.toolCalls.map(call => call.id));
			const chunk = [message];
			let next = index + 1;
			while (next < messages.length && messages[next].role === 'tool') {
				const id = messages[next].toolCallId;
				if (id !== undefined && !ids.has(id)) {
					break;
				}
				chunk.push(messages[next]);
				next++;
			}
			groups.push({ messages: chunk, tokens: estimateTokens(chunk) });
			index = next;
			continue;
		}
		groups.push({ messages: [message], tokens: estimateTokens([message]) });
		index++;
	}
	return groups;
}

/**
 * Head is summarized. Tail is a verbatim suffix of whole tool groups, about `tailTokens` long.
 * The latest real user message stays even when it sits outside that suffix. With a full tail so do the newest tool
 * results: dropped before the model read them, they are only asked for again.
 */
export function partitionTranscript(messages: Message[], tailTokens: number): { head: Message[]; tail: Message[] } {
	const groups = groupMessages(messages);
	let start = groups.length;
	let used = 0;
	while (start > 0) {
		const next = groups[start - 1];
		if (used + next.tokens > tailTokens && start < groups.length) {
			break;
		}
		if (used + next.tokens > tailTokens) {
			if (next.messages.some(message => message.role === 'user' && !isSessionSummary(message))) {
				start -= 1;
			}
			break;
		}
		used += next.tokens;
		start -= 1;
	}
	if (tailTokens >= TAIL_TOKENS) {
		let fresh = groups.length - 1;
		while (fresh >= 0 && groups[fresh].messages[0].role === 'user') {
			fresh--;
		}
		if (fresh >= 0 && fresh < start && groups[fresh].messages.length > 1 && groups[fresh].tokens <= FRESH_RESULT_TOKENS) {
			start = fresh;
		}
	}
	let latestUser = -1;
	for (let index = groups.length - 1; index >= 0; index--) {
		if (groups[index].messages.some(message => message.role === 'user' && !isSessionSummary(message))) {
			latestUser = index;
			break;
		}
	}
	const head: Message[] = [];
	const tail: Message[] = [];
	for (let index = 0; index < groups.length; index++) {
		const chunk = groups[index].messages;
		const protectedUser = latestUser >= 0 && index === latestUser && index < start;
		const steer = latestUser >= 0 && index > latestUser && index < start && chunk.some(message => message.role === 'user');
		if (index >= start || protectedUser || steer) {
			tail.push(...chunk);
		} else {
			head.push(...chunk);
		}
	}
	return { head, tail };
}

/**
 * The split for a rebuild from the task state: only the latest step stays as it was.
 * The request is put back by the caller.
 */
export function partitionForRebuild(messages: Message[], maxTokens = FRESH_RESULT_TOKENS): { head: Message[]; tail: Message[] } {
	const groups = groupMessages(messages);
	let last = groups.length - 1;
	while (last >= 0 && groups[last].messages[0].role === 'user') {
		last--;
	}
	const step = last >= 0 ? groups[last] : undefined;
	const tail = step && step.messages[0].role === 'assistant' && step.messages.length > 1 && step.tokens <= maxTokens ? [...step.messages] : [];
	if (tail.length > 0) {
		tail.push(...groups.slice(last + 1).flatMap(group => group.messages).filter(message => !isSessionSummary(message)));
	}
	const kept = new Set(tail);
	return { head: messages.filter(message => !kept.has(message)), tail };
}

/** True when one of these messages holds the request. */
export function holdsRequest(messages: readonly Message[], request: string): boolean {
	const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
	const wanted = flat(request);
	if (!wanted) {
		return true;
	}
	const probe = wanted.length > 400 ? wanted.slice(0, 400) : wanted;
	const users = messages.filter(message => message.role === 'user').map(message => flat(message.content));
	if (users.some(text => text.includes(probe))) {
		return true;
	}
	// The editor may render parts of the request differently, for example a tool reference.
	const words = [...new Set(wanted.toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? [])].slice(0, 40);
	if (words.length < 4) {
		return false;
	}
	return users.some(text => {
		const lower = text.toLowerCase();
		return words.filter(word => lower.includes(word)).length >= words.length * 0.9;
	});
}

export function renderTranscript(messages: Message[]): string {
	return messages.map(message => {
		const calls = (message.toolCalls ?? []).map(call => `${call.name} ${JSON.stringify(call.input ?? {})}`).join('\n');
		const body = [message.content, calls].filter(part => part.length > 0).join('\n');
		const limit = message.role === 'user' ? 8_000 : 1_500;
		const clipped = body.length > limit ? `${body.slice(0, limit)}\n…` : body;
		const name = message.name ? ` ${message.name}` : '';
		return `${message.role}${name}: ${clipped}`;
	}).join('\n\n');
}

const DECLARATION = /^\s*(?:\d+\|?\s*)?(?:export\s+|pub\s+|public\s+|async\s+|default\s+|abstract\s+)*(?:function|class|interface|type|enum|const|def|func|fn|struct|impl|trait|create\s+table|#{1,3}\s)/i;
const NOTABLE = /\b(?:error|failed|FAIL|exception|Traceback|throw|raise|TODO|FIXME)\b/i;

/** The lines of a long tool result that say what it holds: declarations, errors and lines that match the request. */
function relevantLines(content: string, words: ReadonlySet<string>, limit = 900): string {
	const lines = content.split('\n');
	const scored = lines.map((line, index) => {
		const text = line.trim();
		if (!text) {
			return { index, score: 0 };
		}
		let score = index === 0 ? 10 : 0;
		if (DECLARATION.test(line)) {
			score += 4;
		}
		if (NOTABLE.test(line)) {
			score += 3;
		}
		const lower = text.toLowerCase();
		for (const word of words) {
			if (lower.includes(word)) {
				score += 1;
			}
		}
		return { index, score };
	}).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
	const picked: number[] = [];
	let used = 0;
	for (const { index } of scored) {
		const size = Math.min(lines[index].length, 200) + 1;
		if (used + size > limit) {
			continue;
		}
		picked.push(index);
		used += size;
	}
	return picked.sort((a, b) => a - b).map(index => lines[index].slice(0, 200)).join('\n');
}

function shrinkForSummarizer(messages: Message[]): Message[] {
	const request = messages.filter(message => message.role === 'user' && !isSessionSummary(message)).at(-1)?.content ?? '';
	const words = new Set((request.toLowerCase().match(/[a-z_][a-z0-9_]{3,}/g) ?? []).slice(0, 30));
	return messages.map(message => {
		if (message.role !== 'tool' || message.content.length < 500) {
			return message;
		}
		const kept = relevantLines(message.content, words) || (message.content.split('\n')[0]?.slice(0, 200) ?? '');
		return { ...message, content: `${kept}\n[rest of the tool output omitted from the summary prompt; it remains in the history file]` };
	});
}

export function summarySystem(focus?: string): string {
	const trimmed = focus?.trim();
	return trimmed ? `${SUMMARY_SYSTEM}\n\nFocus on: ${trimmed}` : SUMMARY_SYSTEM;
}

/** Transcript sent to the summary model. Bulky tool output stays in the history file. */
export function summaryTranscript(messages: Message[]): string {
	return summarizerPrompt(messages);
}

function summarizerPrompt(head: Message[]): string {
	const text = renderTranscript(shrinkForSummarizer(head));
	if (text.length <= SUMMARIZER_PROMPT_CHARS) {
		return text;
	}
	return `${text.slice(0, 20_000)}\n\n…[middle omitted; the full transcript is in the history file]…\n\n${text.slice(-50_000)}`;
}

export function fallbackSummary(messages: Message[]): string {
	const users = messages.filter(message => message.role === 'user' && !isSessionSummary(message));
	const previous = messages.find(isSessionSummary);
	const files: string[] = [];
	const commands: string[] = [];
	for (const message of messages) {
		for (const call of message.toolCalls ?? []) {
			collectCall(call, files, commands);
		}
	}
	const lines = [
		'Request:',
		clipLine(users[0]?.content),
		'Corrections from the user:',
		users.slice(1).map(message => clipLine(message.content, 500)).filter(Boolean).join('\n') || '(none)',
		'Files:',
		files.slice(0, 40).join('\n') || '(none)',
		'Commands:',
		commands.slice(0, 40).join('\n') || '(none)',
		'Errors still open:',
		'(see the history file)',
		'Decisions:',
		'(see the history file)',
		'Current step:',
		'Continue from the latest user message.',
		'Next step:',
		clipLine(users.at(-1)?.content, 500),
	];
	if (previous) {
		lines.unshift('Previous summary to merge:', previous.content.slice(0, 4_000), '');
	}
	return lines.join('\n');
}

function collectCall(call: ToolCall, files: string[], commands: string[]): void {
	const input = call.input && typeof call.input === 'object' ? call.input as Record<string, unknown> : {};
	if ((call.name === 'run_terminal' || call.name === 'run_in_terminal') && typeof input.command === 'string') {
		commands.push(input.command);
	}
	const file = typeof input.path === 'string' ? input.path : typeof input.filePath === 'string' ? input.filePath : undefined;
	if (file !== undefined && !files.includes(`${file} — ${call.name}`)) {
		files.push(`${file} — ${call.name}`);
	}
	if (Array.isArray(input.files)) {
		for (const file of input.files) {
			if (file && typeof file === 'object' && typeof (file as { path?: unknown }).path === 'string') {
				files.push(`${(file as { path: string }).path} — ${call.name}`);
			}
		}
	}
}

function clipLine(text: string | undefined, limit = 1000): string {
	if (!text) {
		return '';
	}
	return text.replace(/\s+/g, ' ').slice(0, limit);
}

export function sessionSummaryMessage(summary: string, historyPath: string): Message {
	return {
		role: 'user',
		content: [
			SESSION_SUMMARY_PREFIX,
			'',
			summary.trim(),
			'',
			`History: ${historyPath}`,
			'If a path, command, or error string is missing, read that file with the read tool or search it. Do not invent the missing line.',
		].join('\n'),
	};
}

export async function compactConversation(input: {
	model: AgentModel;
	messages: Message[];
	tailTokens: number;
	modelId: string;
	historyPath: string;
	focus?: string;
}): Promise<Message[] | undefined> {
	const { head, tail } = partitionTranscript(input.messages, input.tailTokens);
	if (head.length === 0) {
		return undefined;
	}
	let summaryText = '';
	try {
		const response = await input.model.complete({
			system: summarySystem(input.focus),
			messages: [{ role: 'user', content: summaryTranscript(head) }],
			tools: [],
			modelId: input.modelId,
			profile: 'parent',
			purpose: 'summarize',
			maxOutputTokens: SUMMARY_OUTPUT_TOKENS,
		});
		summaryText = (response.text ?? '').trim();
	} catch {
		summaryText = '';
	}
	if (!summaryText) {
		summaryText = fallbackSummary(head);
	}
	return [sessionSummaryMessage(summaryText, input.historyPath), ...tail];
}

export function serializeSessionLog(messages: Message[]): string {
	return messages.map(message => JSON.stringify({
		role: message.role,
		content: message.content,
		...(message.name ? { name: message.name } : {}),
		...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
		...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
	})).join('\n') + '\n';
}

export function parseSessionLog(text: string): Message[] {
	const messages: Message[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) {
			continue;
		}
		let value: Partial<Message>;
		try {
			value = JSON.parse(line) as Partial<Message>;
		} catch {
			continue;
		}
		if (value.role !== 'user' && value.role !== 'assistant' && value.role !== 'tool') {
			continue;
		}
		if (typeof value.content !== 'string') {
			continue;
		}
		messages.push({
			role: value.role,
			content: value.content,
			name: typeof value.name === 'string' ? value.name : undefined,
			toolCallId: typeof value.toolCallId === 'string' ? value.toolCallId : undefined,
			toolCalls: Array.isArray(value.toolCalls) ? value.toolCalls as ToolCall[] : undefined,
		});
	}
	return messages;
}

/** File paths, commands and error lines that a good summary must keep. */
export interface CompactionFacts {
	paths: string[];
	errors: string[];
}

const PATH_PATTERN = /(?:[\w.-]+\/)+[\w.-]+\.\w{1,8}\b/g;
const ERROR_PATTERN = /^.*\b(?:Error|TypeError|SyntaxError|ReferenceError|AssertionError|FAIL(?:ED)?|error TS\d+|Traceback)\b.*$/gm;

/** What the transcript's tool results and user messages mention that the summary should not lose. */
export function compactionFacts(messages: Message[]): CompactionFacts {
	const paths = new Set<string>();
	const errors = new Set<string>();
	for (const message of messages) {
		for (const call of message.toolCalls ?? []) {
			for (const value of Object.values((call.input ?? {}) as Record<string, unknown>)) {
				if (typeof value === 'string') {
					for (const found of value.match(PATH_PATTERN) ?? []) {
						paths.add(found);
					}
				}
			}
		}
		if (message.role === 'user' && !isSessionSummary(message)) {
			for (const found of message.content.match(PATH_PATTERN) ?? []) {
				paths.add(found);
			}
		}
		if (message.role === 'tool') {
			for (const line of message.content.match(ERROR_PATTERN) ?? []) {
				errors.add(line.trim().slice(0, 160));
			}
		}
	}
	return { paths: [...paths], errors: [...errors] };
}

export interface CompactionScore {
	pathsKept: number;
	pathsTotal: number;
	errorsKept: number;
	errorsTotal: number;
	/** 1 when nothing was lost. Errors count double: a lost error means the agent repeats the failure. */
	score: number;
	missingPaths: string[];
	missingErrors: string[];
}

/** Scores a summary against the facts of the transcript it replaced. Pure, so it can run in CI. */
export function scoreCompaction(facts: CompactionFacts, summary: string): CompactionScore {
	const missingPaths = facts.paths.filter(item => !summary.includes(item));
	const missingErrors = facts.errors.filter(item => !summary.includes(item.slice(0, 80)));
	const weightTotal = facts.paths.length + facts.errors.length * 2;
	const weightLost = missingPaths.length + missingErrors.length * 2;
	return {
		pathsKept: facts.paths.length - missingPaths.length,
		pathsTotal: facts.paths.length,
		errorsKept: facts.errors.length - missingErrors.length,
		errorsTotal: facts.errors.length,
		score: weightTotal === 0 ? 1 : (weightTotal - weightLost) / weightTotal,
		missingPaths,
		missingErrors,
	};
}
