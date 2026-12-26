import { selectMemories } from './memories.ts';
/**
 * Per-task prompt trim (checklist 6.2.F3, `.tmp/IMprovement.md` P0-B).
 *
 * Every model round resends the repository map, the rules and the skill catalog. On a small
 * change that is most of the prompt (about 14,000 of 19,000 characters on this repository,
 * and the map is nearly all of it). This module classifies the request and, for a small one,
 * produces a compact version of those blocks. Everything here is pure and has no editor imports,
 * so both the standalone runtime (`buildSystemPrompt`) and the editor prompt can use it.
 *
 * Rules the trim keeps:
 * - Never drops the workspace boundary note, the working-style block, the safety / plan-mode
 *   blocks or the debug contract. Those are added by the callers, not trimmed here.
 * - Anything dropped stays discoverable: a trimmed rule keeps its source path and its imperative
 *   lines, skills not shown are listed by name, a compact map says how to get the rest.
 * - When the classifier is not sure the answer is `full` and nothing is trimmed.
 * - Block order is unchanged and the trimmed text depends only on the workspace and on one
 *   query, so within a task the prompt prefix stays identical between rounds (Ollama prefix cache).
 *   {@link TrimSessionMemo} pins the first small decision for a whole session, so later small
 *   follow-ups do not change the prefix; a switch to `full` is one-way for the session.
 *
 * Switch: set `TEENVA_PROMPT_TRIM=0` (or `off`, `false`) to send the full prompt always. The editor
 * also reads the `teenva.agent.trimPrompt` setting. Default is on.
 */

export type TaskSize = 'small' | 'full';

export interface TaskClassification {
	size: TaskSize;
	/** Short machine-readable reason, for logs and tests. */
	reason: string;
}

export interface TrimTurnInput {
	/** The user's message for this turn. */
	query?: string;
	/** Earlier turns in the conversation. */
	historyLength?: number;
	/** Agent mode name. Undefined means the default agent mode. */
	modeName?: string;
}

export interface TrimmableContext {
	rules: readonly string[];
	repoMap?: string;
	/** `- name: description` lines, as `skillCatalog()` writes them. */
	skillCatalog: string;
	memories?: string;
}

/** A conversation this long is treated as open-ended work. */
export const LONG_SESSION_TURNS = 8;
export const SMALL_QUERY_MAX_CHARS = 500;
export const SMALL_QUERY_MAX_WORDS = 90;
export const SMALL_MAX_FILE_PATHS = 3;
export const SMALL_RULES_BUDGET = 3_000;
export const RULE_STUB_CAP = 700;
export const COMPACT_MAP_CAP = 4_500;
export const COMPACT_TREE_LINES = 70;
export const COMPACT_TREE_DEPTH = 1;
export const COMPACT_ARCH_LINES = 14;
export const COMPACT_MANIFEST_LINES = 8;
export const COMPACT_LANGUAGES = 6;
export const SMALL_SKILL_LINES = 20;
export const SKILL_ONE_LINER_CAP = 80;
export const SMALL_MEMORIES_CAP = 1_500;

/** On unless `TEENVA_PROMPT_TRIM` is `0`, `off`, `false` or `no`. */
export function promptTrimEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = env.TEENVA_PROMPT_TRIM?.trim().toLowerCase();
	return !(value === '0' || value === 'off' || value === 'false' || value === 'no');
}

const FILE_PATH = /(?:^|[\s"'`(])((?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|c|h|json|md|yml|yaml|html|css|scss|sql|sh|svelte|vue|toml))(?::\d+)?(?=$|[\s"'`),.;:])/gi;

const SMALL_SIGNAL = /\b(fix|typo|rename|bug|bugs|broken|error|exception|crash|crashes|fails|failing|failed|wrong|off[- ]by[- ]one|null|undefined|tweak|adjust|change|update|replace|bump|remove|delete|lint|flaky|stack ?trace|traceback|doesn'?t work|not working|add (?:a |an |the )?(?:log|logging|comment|param|parameter|argument|check|guard|test|null check|import))\b/i;

const LARGE_SIGNAL = /\b(implement|implementation|build|develop|design|architect\w*|refactor\w*|migrat\w*|rewrite|redesign|overhaul|scaffold|from scratch|end[- ]to[- ]end|entire|whole|codebase|repository|repo|project[- ]wide|across|every|explain|overview|audit|review|roadmap|plan|feature|integrate|integration|support for|set ?up|new (?:module|service|page|endpoint|component|app|application|system|package|command|api)|all (?:the )?(?:files|tests|usages|modules|places|callers|endpoints|components))\b/i;

/**
 * Pure classifier. `small` only when there is positive evidence of a narrow change and none
 * of an open-ended one. Anything else, including an empty query, is `full`.
 */
export function classifyTask(input: TrimTurnInput): TaskClassification {
	const mode = input.modeName?.trim().toLowerCase();
	if (mode && mode !== 'agent' && mode !== 'debug') {
		return { size: 'full', reason: 'mode' };
	}
	if ((input.historyLength ?? 0) >= LONG_SESSION_TURNS) {
		return { size: 'full', reason: 'long-session' };
	}
	const query = (input.query ?? '').trim();
	if (query.length === 0) {
		return { size: 'full', reason: 'empty-query' };
	}
	if (query.length > SMALL_QUERY_MAX_CHARS || query.split(/\s+/).length > SMALL_QUERY_MAX_WORDS) {
		return { size: 'full', reason: 'long-query' };
	}
	const listLines = query.split('\n').filter(line => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line)).length;
	if (listLines >= 3) {
		return { size: 'full', reason: 'multi-part' };
	}
	if (LARGE_SIGNAL.test(query)) {
		return { size: 'full', reason: 'open-ended' };
	}
	const paths = new Set([...query.matchAll(FILE_PATH)].map(match => match[1].toLowerCase()));
	if (paths.size > SMALL_MAX_FILE_PATHS) {
		return { size: 'full', reason: 'many-files' };
	}
	if (SMALL_SIGNAL.test(query) || paths.size > 0) {
		return { size: 'small', reason: paths.size > 0 ? 'named-file' : 'narrow-change' };
	}
	return { size: 'full', reason: 'unsure' };
}

interface MemoEntry {
	size: TaskSize;
	/** The query the small selection was made from. Kept so the prefix stays identical. */
	query: string;
}

/**
 * Pins the first decision of a session. Small stays small with the same selection while later
 * messages are also small. One full message makes the whole session full, because going back
 * and forth would change the system prompt, and with it the cached prefix, on every turn.
 */
export class TrimSessionMemo {
	private readonly entries = new Map<string, MemoEntry>();

	private readonly maxSessions: number;

	constructor(maxSessions = 50) {
		this.maxSessions = maxSessions;
	}

	resolve(sessionKey: string | undefined, classification: TaskClassification, query: string): { size: TaskSize; query: string; reason: string } {
		if (!sessionKey) {
			return { size: classification.size, query, reason: classification.reason };
		}
		const prior = this.entries.get(sessionKey);
		if (!prior) {
			this.remember(sessionKey, { size: classification.size, query });
			return { size: classification.size, query, reason: classification.reason };
		}
		if (prior.size === 'full') {
			return { size: 'full', query, reason: 'session-full' };
		}
		if (classification.size === 'full') {
			this.entries.set(sessionKey, { size: 'full', query });
			return { size: 'full', query, reason: classification.reason };
		}
		return { size: 'small', query: prior.query, reason: 'session-small' };
	}

	clear(): void {
		this.entries.clear();
	}

	private remember(key: string, entry: MemoEntry): void {
		this.entries.set(key, entry);
		while (this.entries.size > this.maxSessions) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			this.entries.delete(oldest);
		}
	}
}

/** Trims the context blocks for a small task. Returns the input unchanged for a `full` task. */
export function trimContextForTask(context: TrimmableContext, size: TaskSize, query: string): TrimmableContext {
	if (size !== 'small') {
		return context;
	}
	const tokens = queryTokens(query);
	return {
		rules: trimRules(context.rules, tokens),
		repoMap: context.repoMap ? compactRepoMap(context.repoMap) : context.repoMap,
		skillCatalog: compactSkillCatalog(context.skillCatalog, tokens),
		memories: context.memories ? capMemories(context.memories, query) : context.memories,
	};
}

const STOPWORDS = new Set([
	'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'there', 'when', 'what', 'why', 'how', 'does', 'not', 'but', 'are', 'was', 'its', 'has', 'have',
	'fix', 'bug', 'bugs', 'file', 'files', 'code', 'function', 'please', 'make', 'change', 'add', 'update', 'error', 'issue', 'should', 'can', 'could', 'would',
	'need', 'want', 'use', 'using', 'wrong', 'broken', 'failing', 'fails', 'test', 'tests',
]);

export function queryTokens(query: string): Set<string> {
	const tokens = new Set<string>();
	for (const word of query.toLowerCase().split(/[^a-z0-9_]+/)) {
		if (word.length >= 3 && !STOPWORDS.has(word)) {
			tokens.add(word);
		}
	}
	return tokens;
}

function relevance(text: string, tokens: Set<string>): number {
	if (tokens.size === 0) {
		return 0;
	}
	const lower = text.toLowerCase();
	let score = 0;
	for (const token of tokens) {
		if (lower.includes(token)) {
			score++;
		}
	}
	return score;
}

const IMPERATIVE = /\b(never|always|must|must not|do not|don't|forbidden|prohibited|required|only)\b/i;

/**
 * Rules arrive as `Source: <path>\n\n<body>`, in precedence order (the later one wins), and that
 * order is kept. Small sets are unchanged. Larger sets: rules that mention the query stay whole
 * (up to the budget); the others shrink to a stub with the source path, the first words, and every
 * imperative line (never, always, must, do not), so a prohibition is never lost.
 */
export function trimRules(rules: readonly string[], tokens: Set<string>, budget = SMALL_RULES_BUDGET): string[] {
	const total = rules.reduce((sum, rule) => sum + rule.length, 0);
	if (total <= budget) {
		return [...rules];
	}
	const scored = rules.map((rule, index) => ({ index, score: relevance(rule, tokens), length: rule.length }));
	const keepWhole = new Set<number>();
	let used = 0;
	for (const item of [...scored].filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)) {
		if (used + item.length <= budget) {
			keepWhole.add(item.index);
			used += item.length;
		}
	}
	return rules.map((rule, index) => keepWhole.has(index) ? rule : ruleStub(rule));
}

function ruleStub(rule: string): string {
	const source = rule.match(/^Source:\s*(.+)/)?.[1]?.trim() ?? '';
	const body = rule.replace(/^Source:[^\n]*\n*/, '').trim();
	if (rule.length <= RULE_STUB_CAP) {
		return rule;
	}
	const lines = body.split('\n').map(line => line.trim()).filter(line => line.length > 0);
	const chosen: string[] = [];
	const push = (line: string) => {
		const cut = line.length > 200 ? `${line.slice(0, 200)}…` : line;
		if (!chosen.includes(cut)) {
			chosen.push(cut);
		}
	};
	for (const line of lines.slice(0, 2)) {
		push(line);
	}
	for (const line of lines.slice(2).filter(entry => IMPERATIVE.test(entry)).slice(0, 6)) {
		push(line);
	}
	let text = chosen.join('\n');
	if (text.length > RULE_STUB_CAP) {
		text = `${text.slice(0, RULE_STUB_CAP)}…`;
	}
	const where = source ? `read ${source}` : 'read the rule file';
	return `${source ? `Source: ${source}\n\n` : ''}${text}\n…[shortened for a small task; ${where} for the full rule]`;
}

/**
 * Compacts the text `buildRepoMap` writes. Keeps the header lines (including the PARTIAL SCAN
 * warning), a shallow tree, the architecture lines, the main languages, lockfile names and a few
 * manifests. Drops the README and AGENTS.md excerpts (the last line names them, so the
 * model can read them), the config file list and the long language table.
 */
export function compactRepoMap(map: string): string {
	if (map.length <= COMPACT_MAP_CAP) {
		return map;
	}
	const sections = splitMapSections(map);
	if (!sections) {
		return cutAtLine(map, COMPACT_MAP_CAP, '…[repository map shortened for a small task; use list_dir and grep for more]');
	}
	const out: string[] = [...sections.head];
	const tree = sections.byName.get('tree');
	if (tree) {
		const lines = tree.filter(line => line.trim().length > 0);
		const twoLevels = lines.filter(line => treeDepth(line) <= COMPACT_TREE_DEPTH);
		// A tree too long for two levels shows the top level only, so every top-level folder is seen.
		const fits = twoLevels.length <= COMPACT_TREE_LINES;
		const kept = fits ? twoLevels : lines.filter(line => treeDepth(line) === 0);
		out.push(fits ? 'Tree (top two levels):' : 'Tree (top level only):', ...kept.slice(0, COMPACT_TREE_LINES));
		if (kept.length > COMPACT_TREE_LINES) {
			out.push('…');
		}
		out.push('');
	}
	const arch = trimBlank(sections.byName.get('architecture') ?? []);
	if (arch.length > 0) {
		out.push('Architecture:', ...arch.slice(0, COMPACT_ARCH_LINES).map(line => line.length > 240 ? `${line.slice(0, 240)}…` : line), '');
	}
	const languages = trimBlank(sections.byName.get('languages') ?? []);
	if (languages.length > 0) {
		out.push(`Main languages (file count): ${languages.slice(0, COMPACT_LANGUAGES).map(line => line.replace(/^-\s*/, '')).join(', ')}`, '');
	}
	const lock = sections.byName.get('lockfiles');
	if (lock) {
		out.push(...trimBlank(lock), '');
	}
	const manifests = trimBlank(sections.byName.get('manifests') ?? []);
	if (manifests.length > 0) {
		out.push('Manifests:', ...manifests.slice(0, COMPACT_MANIFEST_LINES), '');
	}
	out.push(`Compact map for a small task. Use list_dir, grep and read_file for everything not shown here, including the README${sections.byName.has('agents') ? ' and AGENTS.md' : ''}.`);
	const text = out.join('\n');
	return text.length <= COMPACT_MAP_CAP ? text : cutAtLine(text, COMPACT_MAP_CAP, '…[repository map shortened for a small task; use list_dir and grep for more]');
}

const SECTION_HEADERS: Array<[RegExp, string]> = [
	[/^Tree:$/, 'tree'],
	[/^Architecture:$/, 'architecture'],
	[/^Languages by file count:$/, 'languages'],
	[/^Lockfiles \(names only\):/, 'lockfiles'],
	[/^Config \/ env awareness:$/, 'config'],
	[/^Manifests:$/, 'manifests'],
	[/^README \(first screen\):$/, 'readme'],
	[/^AGENTS\.md \(excerpt;/, 'agents'],
];

/** Splits the map at its fixed headings. Returns undefined when the shape is not recognised. */
function splitMapSections(map: string): { head: string[]; byName: Map<string, string[]> } | undefined {
	const lines = map.split('\n');
	const head: string[] = [];
	const byName = new Map<string, string[]>();
	let current: string[] | undefined;
	let freeText = false;
	for (const line of lines) {
		const header: [RegExp, string] | undefined = freeText ? undefined : SECTION_HEADERS.find(([pattern]) => pattern.test(line));
		if (header) {
			current = [];
			byName.set(header[1], current);
			if (header[1] === 'lockfiles') {
				current.push(line);
			}
			if (header[1] === 'readme' || header[1] === 'agents') {
				freeText = header[1] === 'agents';
			}
			continue;
		}
		(current ?? head).push(line);
	}
	return byName.has('tree') ? { head: trimBlankEnd(head), byName } : undefined;
}

function treeDepth(line: string): number {
	const marker = line.search(/[├└]/);
	return marker < 0 ? 0 : Math.floor(marker / 4);
}

function trimBlank(lines: string[]): string[] {
	return lines.filter(line => line.trim().length > 0);
}

function trimBlankEnd(lines: string[]): string[] {
	const copy = [...lines];
	while (copy.length > 0 && copy[copy.length - 1].trim() === '') {
		copy.pop();
	}
	return copy.length > 0 ? [...copy, ''] : copy;
}

function cutAtLine(text: string, cap: number, note: string): string {
	if (text.length <= cap) {
		return text;
	}
	const cut = text.slice(0, cap);
	const newline = cut.lastIndexOf('\n');
	return `${newline > cap / 2 ? cut.slice(0, newline) : cut}\n${note}`;
}

/**
 * One line per skill: the name and the first sentence of its description, capped. More than
 * {@link SMALL_SKILL_LINES} skills: the ones that match the query come first, and the others are
 * listed by name in one line, so nothing is hidden.
 */
export function compactSkillCatalog(catalog: string, tokens: Set<string>): string {
	if (!catalog.trim()) {
		return catalog;
	}
	const entries = catalog.split('\n').filter(line => line.trim().length > 0).map(line => {
		const match = line.match(/^-\s*([^:]+):\s*(.*)$/);
		return match ? { name: match[1].trim(), description: match[2].trim(), raw: line } : { name: '', description: '', raw: line };
	});
	const one = (entry: (typeof entries)[number]) => entry.name
		? `- ${entry.name}: ${oneLiner(entry.description)}`
		: entry.raw;
	if (entries.length <= SMALL_SKILL_LINES) {
		return entries.map(one).join('\n');
	}
	const ranked = entries.map((entry, index) => ({ entry, index, score: relevance(`${entry.name} ${entry.description}`, tokens) }));
	const shown = new Set([...ranked].sort((a, b) => b.score - a.score || a.index - b.index).slice(0, SMALL_SKILL_LINES).map(item => item.index));
	const lines = ranked.filter(item => shown.has(item.index)).map(item => one(item.entry));
	const hidden = ranked.filter(item => !shown.has(item.index)).map(item => item.entry.name || item.entry.raw.slice(0, 40));
	return `${lines.join('\n')}\nOther skills (names only; load one when the task matches): ${hidden.join(', ')}`;
}

function oneLiner(description: string): string {
	const sentence = description.split(/(?<=[.!?])\s/)[0] ?? description;
	return sentence.length > SKILL_ONE_LINER_CAP ? `${sentence.slice(0, SKILL_ONE_LINER_CAP - 1)}…` : sentence;
}

function capMemories(memories: string, query: string): string {
	if (memories.length > SMALL_MEMORIES_CAP && query.trim()) {
		// Keep the lines that matter to this task (6.10.F3), not just the first ones.
		const ranked = selectMemories(memories, query, { maxChars: SMALL_MEMORIES_CAP });
		if (ranked.length <= SMALL_MEMORIES_CAP + 200) {
			return ranked;
		}
	}
	return cutAtLine(memories, SMALL_MEMORIES_CAP, '…[older memories not shown; read .teenva/memories.md]');
}

/** Tools for wide or side work. A narrow change does not need their schemas in every round. */
const SMALL_TASK_TOOL_GROUPS: ReadonlyArray<{ names: readonly string[]; needed: RegExp }> = [
	{ names: ['resume_task', 'interrupt_task', 'best_of_n'], needed: /\b(sub-?agents?|agents?|delegate|parallel|best[- ]of|variants?|in the background)\b/i },
	{ names: ['create_pull_request'], needed: /\b(pull request|pr|merge request|open a pr)\b/i },
	{ names: ['fetch_url', 'web_search'], needed: /\b(url|docs?|documentation|website|web ?page|search the web|google|fetch|link|latest|release notes)\b|https?:|www\./i },
	{ names: ['ocr_image', 'transcribe_audio'], needed: /\b(image|images|picture|screenshot|png|jpe?g|gif|webp|scan|ocr|audio|recording|mp3|wav|transcri\w+)\b/i },
	{ names: ['speak'], needed: /\b(speak|say it|read (?:it )?aloud|voice|tts|audio)\b/i },
];

/**
 * Tool names to leave out of a small task's request (an empty set for a `full` one). Anything the request
 * names comes back (switch: `TEENVA_SMALL_TASK_TOOLS=0`): say "subagent", "pull request", a URL or an image and those tools stay.
 * `task` and `apply_task_patch` stay: a review or exploration sub-agent is how the model checks its own edits.
 * `remember`, the check tools, `todo_write`, `finish` and `ask_user` are never dropped.
 */
export function smallTaskToolDrops(size: TaskSize, query: string, env: Record<string, string | undefined> = process.env): Set<string> {
	const drops = new Set<string>();
	if (size !== 'small' || /^(0|off|false|no)$/i.test((env.TEENVA_SMALL_TASK_TOOLS ?? '').trim())) {
		return drops;
	}
	for (const group of SMALL_TASK_TOOL_GROUPS) {
		if (!group.needed.test(query)) {
			for (const name of group.names) {
				drops.add(name);
			}
		}
	}
	return drops;
}
