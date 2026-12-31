/**
 * Context relevance measurement: how much of what retrieval put in front of the model did the agent
 * actually use? Recall and MRR on fixtures (metrics.ts) only say whether the right file was found. This says
 * whether the other files were noise.
 *
 * `ContextUsageTracker` is pure. The caller feeds it each retrieval (search tool result, pre-retrieval block),
 * each later tool call, and the final assistant text. A retrieved file counts as
 *   read    when a read tool targets it after that retrieval,
 *   edited  when an edit tool does,
 *   cited   when its path appears in the final assistant text.
 * Tokens of the retrieved snippets for files that were none of those are the "unused" share.
 *
 * `TEENVA_CONTEXT_USAGE=0` disables the tracker where it is wired in (runtime, editor).
 */

import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { workspaceIndexDir } from '../workspace-state.ts';

export const CONTEXT_USAGE_FILE = 'context-usage.jsonl';

export function contextUsagePath(workspaceRoot: string): string {
	return path.join(workspaceIndexDir(workspaceRoot), CONTEXT_USAGE_FILE);
}
/** Lines kept in the JSONL. Older lines are dropped when it grows past this. */
export const CONTEXT_USAGE_MAX_LINES = 500;
const MAX_PER_QUERY_IN_LINE = 20;
const MAX_FILES_IN_LINE = 30;
const MAX_TRACKED_RETRIEVALS = 200;
const CHARS_PER_TOKEN = 4;

/** On unless `TEENVA_CONTEXT_USAGE` is `0`, `false`, `off` or `no`. */
export function contextUsageEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = (env.TEENVA_CONTEXT_USAGE ?? '').trim().toLowerCase();
	return !(value === '0' || value === 'false' || value === 'off' || value === 'no');
}

/** Opt-in (`TEENVA_CONTEXT_USAGE_REPORT=1`) switch for sending usage to the backend. */
export function contextUsageReportEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = (env.TEENVA_CONTEXT_USAGE_REPORT ?? '').trim().toLowerCase();
	return value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

export interface ContextUsageHit {
	path: string;
	/** Estimated tokens of the retrieved snippet for this hit. Falls back to `text` length, then 0. */
	tokens?: number;
	text?: string;
}

export interface ContextUsageRetrieval {
	queryId: string;
	query: string;
	hits: readonly ContextUsageHit[];
	/** Size of the whole prompt this retrieval was part of, when known. */
	promptTokens?: number;
}

export interface ContextUsageQuerySummary {
	queryId: string;
	query: string;
	hits: number;
	files: number;
	read: number;
	edited: number;
	cited: number;
	readShare: number;
	editedShare: number;
	citedShare: number;
	tokens: number;
	unusedTokens: number;
	unusedTokenShare: number;
	promptTokens?: number;
	/** Retrieved tokens as a share of the prompt, when `promptTokens` is known. */
	promptShare?: number;
}

export interface ContextUsageSummary {
	retrievals: number;
	retrievedFiles: number;
	readShare: number;
	editedShare: number;
	citedShare: number;
	/** Files read, edited or cited, over retrieved files. */
	usedShare: number;
	retrievedTokens: number;
	unusedTokens: number;
	/** Tokens of retrieved snippets for files never read, edited or cited, over all retrieved tokens. */
	unusedTokenShare: number;
	perQuery: ContextUsageQuerySummary[];
}

export interface ContextUsageUsage {
	query_id: string;
	hits_total: number;
	read: string[];
	edited: string[];
	cited: string[];
}

interface StoredRetrieval {
	seq: number;
	queryId: string;
	query: string;
	hitCount: number;
	promptTokens?: number;
	/** Per unique file: tokens retrieved for it. */
	files: Map<string, number>;
}

interface UseEvent {
	seq: number;
	path: string;
}

const READ_NAME = /^(?:copilot_)?(?:read_?files?|read|view|cat|open_?file)$/i;
const EDIT_NAME = /^(?:copilot_)?(?:edit|create_?file|delete_?file|write_?file|replace_?string(?:_in_file)?|multi_?replace_?string(?:_in_file)?|insert_?edit(?:_into_file)?|apply_?patch|edit_?notebook(?:_file)?|str_replace(?:_editor)?|replace)$/i;

export function isReadToolName(name: string): boolean {
	return READ_NAME.test(name);
}

export function isEditToolName(name: string): boolean {
	return EDIT_NAME.test(name);
}

const PATH_KEYS = new Set(['path', 'filePath', 'file', 'uri', 'target_file', 'notebookPath', 'file_path']);
const SKIP_KEYS = new Set(['command', 'old', 'new', 'oldString', 'newString', 'content', 'query', 'body', 'explanation', 'text', 'prompt', 'arguments', 'stdout', 'stderr', 'replacement']);

/** Paths a tool call names (`path`, `files: [{path}]`, patch headers). Skips edit bodies and command text. */
export function toolInputPaths(input: unknown): string[] {
	const found: string[] = [];
	let value: unknown = input;
	if (typeof input === 'string') {
		try {
			value = JSON.parse(input) as unknown;
		} catch {
			return patchHeaders(input);
		}
	}
	walk(value, 0, found);
	return [...new Set(found)];
}

function walk(value: unknown, depth: number, found: string[]): void {
	if (depth > 5 || value === null || typeof value !== 'object') {
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			walk(item, depth + 1, found);
		}
		return;
	}
	for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
		if (key === 'input' || key === 'patch') {
			if (typeof child === 'string') {
				found.push(...patchHeaders(child));
			}
			continue;
		}
		if (SKIP_KEYS.has(key)) {
			continue;
		}
		if (key === 'files' && Array.isArray(child)) {
			for (const item of child) {
				if (typeof item === 'string' && item.trim()) {
					found.push(item.trim());
				} else {
					walk(item, depth + 1, found);
				}
			}
			continue;
		}
		if (PATH_KEYS.has(key) && typeof child === 'string' && child.trim()) {
			found.push(child.trim());
			continue;
		}
		walk(child, depth + 1, found);
	}
}

function patchHeaders(text: string): string[] {
	const out: string[] = [];
	for (const match of text.matchAll(/^\*\*\*\s+(?:Update|Add|Delete) File:\s+(.+?)\s*$/gm)) {
		if (match[1]) {
			out.push(match[1].trim());
		}
	}
	return out;
}

/**
 * Paths named by search output lines of the form `path:line: text` (the standalone `search` tool, grep style).
 * Each line is one hit whose tokens are its own length. Header lines and lines without a path are skipped.
 */
export function parseSearchOutputHits(output: string): ContextUsageHit[] {
	const hits: ContextUsageHit[] = [];
	for (const line of output.split('\n')) {
		const match = /^([^\s:][^:\n]*?\.[A-Za-z0-9_]{1,8}):\d+(?::|\s|$)/.exec(line);
		if (match) {
			hits.push({ path: match[1], tokens: Math.ceil(line.length / CHARS_PER_TOKEN) });
		}
	}
	return hits;
}

export class ContextUsageTracker {
	private seq = 0;
	private readonly retrievals: StoredRetrieval[] = [];
	private readonly reads: UseEvent[] = [];
	private readonly edits: UseEvent[] = [];
	private citedText = '';

	private readonly options: { workspaceRoot?: string };

	constructor(options: { workspaceRoot?: string } = {}) {
		this.options = options;
	}

	/** Record one retrieval. Empty hit lists are counted as a retrieval but add no files. */
	recordRetrieval(input: ContextUsageRetrieval): void {
		const files = new Map<string, number>();
		for (const hit of input.hits) {
			const file = this.normalize(hit.path);
			if (!file) {
				continue;
			}
			const tokens = hitTokens(hit);
			files.set(file, (files.get(file) ?? 0) + tokens);
		}
		this.retrievals.push({
			seq: ++this.seq,
			queryId: input.queryId,
			query: input.query.slice(0, 160),
			hitCount: input.hits.length,
			promptTokens: input.promptTokens !== undefined && Number.isFinite(input.promptTokens) ? input.promptTokens : undefined,
			files,
		});
		if (this.retrievals.length > MAX_TRACKED_RETRIEVALS) {
			this.retrievals.shift();
		}
	}

	/** Record a tool call made after retrieval. Reads and edits mark retrieved files; other tools are ignored. */
	recordToolCall(name: string, input: unknown): void {
		const read = isReadToolName(name);
		const edit = !read && isEditToolName(name);
		if (!read && !edit) {
			return;
		}
		const seq = ++this.seq;
		for (const raw of toolInputPaths(input)) {
			const file = this.normalize(raw);
			if (file) {
				(read ? this.reads : this.edits).push({ seq, path: file });
			}
		}
	}

	/** The final assistant text. Retrieved files whose path appears in it count as cited. */
	recordFinalText(text: string | undefined): void {
		if (text) {
			this.citedText = `${this.citedText}\n${text}`.slice(-200_000);
		}
	}

	get retrievalCount(): number {
		return this.retrievals.length;
	}

	summary(): ContextUsageSummary {
		const allFiles = new Set<string>();
		const readFiles = new Set<string>();
		const editedFiles = new Set<string>();
		const citedFiles = new Set<string>();
		let totalTokens = 0;
		let unusedTokens = 0;
		const perQuery: ContextUsageQuerySummary[] = [];
		const citedLookup = this.citedLookup();

		for (const retrieval of this.retrievals) {
			let read = 0;
			let edited = 0;
			let cited = 0;
			let tokens = 0;
			let unused = 0;
			for (const [file, fileTokens] of retrieval.files) {
				const wasRead = this.used(this.reads, file, retrieval.seq);
				const wasEdited = this.used(this.edits, file, retrieval.seq);
				const wasCited = citedLookup(file);
				allFiles.add(file);
				read += wasRead ? 1 : 0;
				edited += wasEdited ? 1 : 0;
				cited += wasCited ? 1 : 0;
				if (wasRead) {
					readFiles.add(file);
				}
				if (wasEdited) {
					editedFiles.add(file);
				}
				if (wasCited) {
					citedFiles.add(file);
				}
				tokens += fileTokens;
				if (!wasRead && !wasEdited && !wasCited) {
					unused += fileTokens;
				}
			}
			totalTokens += tokens;
			unusedTokens += unused;
			const files = retrieval.files.size;
			perQuery.push({
				queryId: retrieval.queryId,
				query: retrieval.query,
				hits: retrieval.hitCount,
				files,
				read,
				edited,
				cited,
				readShare: share(read, files),
				editedShare: share(edited, files),
				citedShare: share(cited, files),
				tokens,
				unusedTokens: unused,
				unusedTokenShare: share(unused, tokens),
				...(retrieval.promptTokens !== undefined ? { promptTokens: retrieval.promptTokens, promptShare: share(tokens, retrieval.promptTokens) } : {}),
			});
		}

		// A file read for one query and merely retrieved for another counts as read overall: the share is per distinct file.
		const used = new Set<string>([...readFiles, ...editedFiles, ...citedFiles]);
		return {
			retrievals: this.retrievals.length,
			retrievedFiles: allFiles.size,
			readShare: share(readFiles.size, allFiles.size),
			editedShare: share(editedFiles.size, allFiles.size),
			citedShare: share(citedFiles.size, allFiles.size),
			usedShare: share(used.size, allFiles.size),
			retrievedTokens: totalTokens,
			unusedTokens,
			unusedTokenShare: share(unusedTokens, totalTokens),
			perQuery,
		};
	}

	/** The `query_id` / `read` / `edited` / `cited` body for the backend usage endpoint, one per retrieval with a query id. */
	usageReports(): ContextUsageUsage[] {
		const citedLookup = this.citedLookup();
		const reports: ContextUsageUsage[] = [];
		for (const retrieval of this.retrievals) {
			if (!retrieval.queryId) {
				continue;
			}
			const files = [...retrieval.files.keys()];
			reports.push({
				query_id: retrieval.queryId,
				hits_total: retrieval.hitCount,
				read: files.filter(file => this.used(this.reads, file, retrieval.seq)),
				edited: files.filter(file => this.used(this.edits, file, retrieval.seq)),
				cited: files.filter(file => citedLookup(file)),
			});
		}
		return reports;
	}

	/** One JSON-serializable record for `.teenva/index/context-usage.jsonl`. */
	toRecord(extra: { sessionId?: string } = {}): Record<string, unknown> {
		const summary = this.summary();
		return {
			ts: new Date().toISOString(),
			...(extra.sessionId ? { sessionId: extra.sessionId.slice(0, 64) } : {}),
			retrievals: summary.retrievals,
			retrievedFiles: summary.retrievedFiles,
			readShare: round(summary.readShare),
			editedShare: round(summary.editedShare),
			citedShare: round(summary.citedShare),
			usedShare: round(summary.usedShare),
			retrievedTokens: summary.retrievedTokens,
			unusedTokens: summary.unusedTokens,
			unusedTokenShare: round(summary.unusedTokenShare),
			perQuery: summary.perQuery.slice(0, MAX_PER_QUERY_IN_LINE).map(row => ({
				queryId: row.queryId.slice(0, 64),
				query: row.query,
				files: row.files,
				read: row.read,
				edited: row.edited,
				cited: row.cited,
				tokens: row.tokens,
				unusedTokens: row.unusedTokens,
				...(row.promptShare !== undefined ? { promptShare: round(row.promptShare) } : {}),
			})),
			paths: this.retrievals.length === 0 ? [] : [...new Set(this.retrievals.flatMap(row => [...row.files.keys()]))].slice(0, MAX_FILES_IN_LINE),
		};
	}

	private used(events: readonly UseEvent[], file: string, afterSeq: number): boolean {
		return events.some(event => event.seq > afterSeq && samePath(event.path, file));
	}

	private citedLookup(): (file: string) => boolean {
		const text = this.citedText.replace(/\\/g, '/');
		if (!text.trim()) {
			return () => false;
		}
		const all = new Set<string>();
		for (const retrieval of this.retrievals) {
			for (const file of retrieval.files.keys()) {
				all.add(file);
			}
		}
		const baseCount = new Map<string, number>();
		for (const file of all) {
			const base = path.posix.basename(file);
			baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
		}
		return file => {
			if (mentions(text, file)) {
				return true;
			}
			const base = path.posix.basename(file);
			// A bare file name counts only when no other retrieved file shares it.
			return base.length >= 5 && baseCount.get(base) === 1 && mentions(text, base);
		};
	}

	private normalize(raw: string): string | undefined {
		let value = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^file:\/\//, '');
		value = value.replace(/[#?].*$/, '').replace(/:\d+(?::\d+)?$/, '');
		if (!value) {
			return undefined;
		}
		const root = this.options.workspaceRoot?.replace(/\\/g, '/').replace(/\/+$/, '');
		if (root && value.startsWith(`${root}/`)) {
			value = value.slice(root.length + 1);
		}
		value = value.replace(/^\.\//, '');
		return value || undefined;
	}
}

function hitTokens(hit: ContextUsageHit): number {
	if (typeof hit.tokens === 'number' && Number.isFinite(hit.tokens) && hit.tokens >= 0) {
		return hit.tokens;
	}
	return hit.text ? Math.ceil(hit.text.length / CHARS_PER_TOKEN) : 0;
}

function share(part: number, whole: number): number {
	return whole > 0 ? part / whole : 0;
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

/** Equal, or one is a path suffix of the other (`/abs/repo/src/a.ts` vs `src/a.ts`). */
function samePath(a: string, b: string): boolean {
	return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

function mentions(text: string, needle: string): boolean {
	let from = 0;
	for (;;) {
		const index = text.indexOf(needle, from);
		if (index < 0) {
			return false;
		}
		const before = index === 0 ? '' : text[index - 1];
		const after = text[index + needle.length] ?? '';
		if (!/[A-Za-z0-9_.-]/.test(before) && !/[A-Za-z0-9_]/.test(after)) {
			return true;
		}
		from = index + 1;
	}
}

// --- JSONL log -------------------------------------------------------------------------------------------

/** Append one record to the workspace context-usage log, keeping the last `CONTEXT_USAGE_MAX_LINES` lines. Errors are swallowed. */
export async function appendContextUsageSample(workspaceRoot: string, record: Record<string, unknown>): Promise<void> {
	if (typeof record.retrievals !== 'number' || record.retrievals <= 0) {
		return;
	}
	const file = contextUsagePath(workspaceRoot);
	const line = JSON.stringify(record);
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await appendFile(file, `${line}\n`, 'utf8');
		const info = await stat(file);
		if (info.size > CONTEXT_USAGE_MAX_LINES * 2_000) {
			const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
			await writeFile(file, `${lines.slice(-CONTEXT_USAGE_MAX_LINES).join('\n')}\n`, 'utf8');
		}
	} catch {
		// Idle metrics must not break a turn.
	}
}

/** The same append through a host that has no append (the standalone runtime). Bounded to the last lines. */
export async function appendContextUsageViaHost(
	host: { workspaceRoot: string; readFile(path: string): Promise<string>; writeFile(path: string, content: string): Promise<void>; fileExists(path: string): Promise<boolean> },
	record: Record<string, unknown>,
): Promise<void> {
	if (typeof record.retrievals !== 'number' || record.retrievals <= 0) {
		return;
	}
	const file = contextUsagePath(host.workspaceRoot);
	try {
		const existing = (await host.fileExists(file)) ? (await host.readFile(file)).split('\n').filter(Boolean) : [];
		existing.push(JSON.stringify(record));
		await host.writeFile(file, `${existing.slice(-CONTEXT_USAGE_MAX_LINES).join('\n')}\n`);
	} catch {
		// Idle metrics must not break a turn.
	}
}

export interface ContextUsageLogSummary {
	count: number;
	retrievals: number;
	meanReadShare: number;
	meanEditedShare: number;
	meanCitedShare: number;
	meanUsedShare: number;
	/** Token-weighted over all lines. */
	unusedTokenShare: number;
}

/** Summarise the context-usage log. Bad lines are skipped. */
export function summarizeContextUsageLog(text: string): ContextUsageLogSummary {
	const rows: Array<Record<string, number>> = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) {
			continue;
		}
		try {
			const row = JSON.parse(line) as Record<string, unknown>;
			if (typeof row.retrievals === 'number' && typeof row.readShare === 'number') {
				rows.push(row as unknown as Record<string, number>);
			}
		} catch {
			// A torn line from a crash mid-write.
		}
	}
	const mean = (key: string): number => (rows.length ? rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) / rows.length : 0);
	const tokens = rows.reduce((sum, row) => sum + (Number(row.retrievedTokens) || 0), 0);
	const unused = rows.reduce((sum, row) => sum + (Number(row.unusedTokens) || 0), 0);
	return {
		count: rows.length,
		retrievals: rows.reduce((sum, row) => sum + row.retrievals, 0),
		meanReadShare: mean('readShare'),
		meanEditedShare: mean('editedShare'),
		meanCitedShare: mean('citedShare'),
		meanUsedShare: mean('usedShare'),
		unusedTokenShare: share(unused, tokens),
	};
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** Text section for `npm run metrics`. Empty when the log has no usable lines. */
export function formatContextUsage(name: string, summary: ContextUsageLogSummary): string {
	if (summary.count === 0) {
		return '';
	}
	return [
		`Context usage (${name}): ${summary.count} sessions, ${summary.retrievals} retrievals`,
		`  retrieved files later read   ${pct(summary.meanReadShare)}`,
		`  retrieved files later edited ${pct(summary.meanEditedShare)}`,
		`  retrieved files cited        ${pct(summary.meanCitedShare)}`,
		`  retrieved files used (any)   ${pct(summary.meanUsedShare)}`,
		`  unused retrieved tokens      ${pct(summary.unusedTokenShare)}`,
	].join('\n');
}

/** Read the workspace context-usage log and format it. Empty string when the file is absent. */
export async function contextUsageReportSection(workspaceRoot: string): Promise<string> {
	try {
		const text = await readFile(contextUsagePath(workspaceRoot), 'utf8');
		return formatContextUsage(CONTEXT_USAGE_FILE, summarizeContextUsageLog(text));
	} catch {
		return '';
	}
}
