import type { Message } from '../types.ts';
import { canonicalToolName, isCheckCommand } from '../verification.ts';
import { planClearing, type Clearing } from './clearing.ts';
import { buildWorkingCode, contextBudget, memorySummary, symbolName, type WorkingCode } from './context.ts';
import { askedRange, changedView, focusRead, isExactRead, outlineOnly, readRequest, readShare, savedTokens, type FocusedRead } from './focus-read.ts';
import { errorLines, findingHash, pathsIn, TaskState, type Finding } from './task-state.ts';
import type { ReadEntry } from './read-log.ts';
import { asRecord, changedRange, clip, covers, findLines, identifiers, rangeText, relativePath, str, type LineRange } from './text.ts';
import { findSymbol, symbolAt, type FileTree } from './tree.ts';
import type { WorkspaceMemory } from './workspace.ts';

export const REMEMBER_TASK_TOOL_NAME = 'remember_task';

export const REMEMBER_TASK_TOOL = {
	name: REMEMBER_TASK_TOOL_NAME,
	description: 'Save a finding or decision about the current task, so it is kept when the conversation is shortened. Optional.',
	inputSchema: {
		type: 'object',
		properties: {
			text: { type: 'string', description: 'One sentence.' },
			kind: { type: 'string', enum: ['finding', 'decision'] },
			filePath: { type: 'string', description: 'The file it is about.' },
			symbol: { type: 'string', description: 'The function, class or type it is about.' },
		},
		required: ['text'],
	},
};

export const MEMORY_STYLE_NOTE = `# Working memory

read_file shows the part of a file that matters for the task, with an outline of the rest. Ask for more only when you need it.
After reading, say in one sentence what you learned. Keep progress messages to one sentence.
Refer to code by path and symbol name, and quote only the lines that matter.
In the final reply, describe the changes and checks that really happened.`;

const EDITS = new Set(['create_file', 'replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file', 'apply_patch', 'edit', 'delete_file']);
const SEARCHES = new Set(['grep_search', 'semantic_search', 'file_search', 'search', 'search_workspace_symbols', 'explore_code', 'find_references', 'go_to_definition', 'vscode_listCodeUsages']);
const CHECKS = new Set(['get_errors', 'runTests', 'run_tests', 'run_task', 'create_and_run_task']);
const TERMINALS = new Set(['run_in_terminal', 'run_terminal']);
const TODOS = new Set(['manage_todo_list', 'todo_write']);

export interface MemoryMetrics {
	savedTokens: number;
	focusedReads: number;
	repeatedReads: number;
	clearedResults: number;
	memoryCompactions: number;
	memoryMs: number;
}

export interface ToolOutcome {
	id: string;
	name: string;
	input: unknown;
	output: string;
	failed: boolean;
}

/** The part of the asked range that the tool's own output really holds. */
function delivered(lines: readonly string[], [start, end]: LineRange, output: string): LineRange {
	let used = 0;
	for (let line = start; line <= end; line++) {
		used += lines[line - 1].length + 1;
		if (used > output.length + 1) {
			return [start, Math.max(start, line - 1)];
		}
	}
	return [start, end];
}

/** True when the tool's output is this file's content, so replacing it shows nothing the tool held back. */
function holdsContent(lines: readonly string[], [start, end]: LineRange, output: string): boolean {
	for (let line = start; line <= end; line++) {
		const text = lines[line - 1].trim();
		if (text.length >= 4) {
			return output.includes(text.slice(0, 120));
		}
	}
	return output.trim().length > 0;
}


function replyKey(message: Message): string {
	return message.toolCalls?.[0]?.id ?? message.content.slice(0, 80);
}

/** One chat's use of the agent memory. */
export class MemorySession {
	readonly task: TaskState;
	readonly workspace: WorkspaceMemory;
	readonly metrics: MemoryMetrics = { savedTokens: 0, focusedReads: 0, repeatedReads: 0, clearedResults: 0, memoryCompactions: 0, memoryMs: 0 };
	/** How many characters of a tool result reach the prompt. */
	previewChars = Infinity;
	private readsInStep = 0;
	private readRank = 0;
	private readonly captured = new Set<string>();
	private readonly before = new Map<string, readonly string[]>();
	private lastCompaction = -100;
	private working: WorkingCode | undefined;
	private stepCode: WorkingCode | undefined;
	private workingStep = '';
	/** Files this chat read. Their trees come from the workspace memory. */
	private readonly seen = new Set<string>();

	constructor(workspace: WorkspaceMemory, task = new TaskState(), sessionId?: string) {
		this.workspace = workspace;
		this.task = task;
		if (workspace.store && sessionId) {
			task.reads.persist(workspace.store, sessionId);
		}
	}

	private async timed<T>(work: () => Promise<T>): Promise<T> {
		const started = performance.now();
		try {
			return await work();
		} finally {
			this.metrics.memoryMs += performance.now() - started;
		}
	}

	private path(file: string | undefined): string | undefined {
		return file ? relativePath(this.workspace.root, file) : undefined;
	}

	private async tree(path: string): Promise<FileTree | undefined> {
		const tree = await this.workspace.tree(path);
		if (tree) {
			this.seen.delete(path);
			this.seen.add(path);
			if (this.seen.size > 24) {
				this.seen.delete(this.seen.values().next().value as string);
			}
		}
		return tree;
	}

	private lookups: Map<string, FileTree | undefined> | undefined;

	private seenTree(path: string): FileTree | undefined {
		if (!this.seen.has(path)) {
			return undefined;
		}
		if (!this.lookups) {
			return this.workspace.knownTree(path, () => this.task.reads.snapshot(path));
		}
		if (!this.lookups.has(path)) {
			this.lookups.set(path, this.workspace.knownTree(path, () => this.task.reads.snapshot(path)));
		}
		return this.lookups.get(path);
	}

	private batch<T>(work: () => T): T {
		this.lookups = new Map();
		try {
			return work();
		} finally {
			this.lookups = undefined;
		}
	}

	/** A new reply of the model with these calls. */
	beginStep(calls: ReadonlyArray<{ name: string }>): void {
		this.task.nextStep();
		this.before.clear();
		this.readsInStep = calls.filter(call => canonicalToolName(call.name) === 'read_file').length;
		this.readRank = 0;
	}

	/** Before an edit runs: remember the content it changes. */
	async beforeTool(name: string, paths: readonly string[]): Promise<void> {
		if (!EDITS.has(canonicalToolName(name))) {
			return;
		}
		for (const file of paths) {
			const path = this.path(file);
			const cached = path ? await this.workspace.file(path) : undefined;
			if (path && cached) {
				this.before.set(path, cached.lines);
			}
		}
	}

	/** Records a finished call and returns the text the model should see. */
	async afterTool(outcome: ToolOutcome, paths: readonly string[] = []): Promise<string> {
		return this.timed(async () => {
			const name = canonicalToolName(outcome.name);
			const input = asRecord(outcome.input);
			if (EDITS.has(name) && outcome.failed) {
				this.before.clear();
			}
			if (name === 'read_file') {
				return outcome.failed ? outcome.output : this.read(outcome.id, input, outcome.output);
			}
			if (TODOS.has(name) && !outcome.failed) {
				this.task.setSteps(input);
			} else if (EDITS.has(name) && !outcome.failed) {
				await this.edit(name, input, paths);
			} else if (SEARCHES.has(name) && !outcome.failed) {
				return this.batch(() => this.search(name, input, outcome.output));
			} else if (CHECKS.has(name) || (TERMINALS.has(name) && isCheckCommand(str(input.command) ?? ''))) {
				const errors = errorLines(outcome.output);
				const exit = /exit(?:ed with)?(?: code| status)?:?\s*(-?\d+)/i.exec(outcome.output)?.[1];
				const passed = !outcome.failed && (exit === undefined || exit === '0') && !(name === 'get_errors' ? errors.length > 0 : /\b[1-9]\d* (?:failed|failing|errors?)\b|\berror TS\d+|Traceback \(most recent/.test(outcome.output));
				this.task.addCheck({ command: str(input.command) ?? name, passed, errors: passed ? [] : errors });
			}
			return outcome.output;
		});
	}

	private async read(id: string, input: Record<string, unknown>, output: string): Promise<string> {
		const path = this.path(str(input.filePath) ?? str(input.path));
		const rank = this.readRank++;
		if (!path) {
			return output;
		}
		const file = await this.workspace.file(path);
		if (!file || file.lines.length === 0) {
			return output;
		}
		const request = readRequest(input);
		const asked = askedRange(request, file.lines.length);
		if (!holdsContent(file.lines, asked, output)) {
			return output;
		}
		const log = this.task.reads;
		const verdict = log.verdict(path, file.hash, asked, this.task.step);
		const known = this.task.findingsFor(path).slice(-3).map(item => `Known: ${item.text}`).join('\n');
		const record = (ranges: LineRange[], focused: boolean) => log.add({ path, ranges: focused ? ranges : [delivered(file.lines, asked, output.slice(0, this.previewChars))], hash: file.hash, step: this.task.step, callId: id, focused }, file.lines);
		const show = (view: FocusedRead, prefix = '') => {
			record(view.ranges, view.focused);
			const text = prefix ? `${prefix}\n${view.text}` : view.text;
			this.metrics.savedTokens += savedTokens(output, text);
			return text;
		};

		if (request.full) {
			const whole = file.lines.join('\n');
			const text = asked[0] === 1 && asked[1] === file.lines.length ? output : whole;
			log.add({ path, ranges: [delivered(file.lines, [1, file.lines.length], text.slice(0, this.previewChars))], hash: file.hash, step: this.task.step, callId: id, focused: false }, file.lines);
			return text;
		}
		// An exact range that was not shown yet is always answered.
		const exactNew = isExactRead(request, file.lines.length) && !covers(verdict.shown, asked);
		if (!request.full && !request.symbol && !request.focus && !exactNew) {
			if (verdict.kind === 'in-context') {
				this.metrics.repeatedReads++;
				const text = `${path} ${rangeText([asked])} is already in context above and has not changed.`;
				this.metrics.savedTokens += savedTokens(output, text);
				return text;
			}
			if (verdict.kind === 'stop') {
				this.metrics.repeatedReads++;
				const tree = await this.tree(path);
				if (tree) {
					const now = this.task.currentStep?.text;
					const view = outlineOnly(tree);
					const text = [known, view.text, `You read this file ${verdict.count} times and it has not changed. Continue with ${now ? `the current step: ${now}` : 'the task'}. Use full: true only if you need lines you have not seen.`].filter(Boolean).join('\n');
					this.metrics.savedTokens += savedTokens(output, text);
					return text;
				}
			}
			if (verdict.kind === 'changed') {
				const old = log.snapshot(path);
				const range = old ? changedRange(old.lines, file.lines) : undefined;
				const tree = range ? await this.tree(path) : undefined;
				if (range && tree && range[1] - range[0] < 100) {
					return show(changedView(tree, range));
				}
			}
		}

		if (request.full) {
			record([asked], false);
			return output;
		}
		if (verdict.kind === 'new' && !request.symbol && !request.focus && !isExactRead(request, file.lines.length) && verdict.shown.length > 0 && log.of(path).some(entry => entry.callId === undefined && entry.hash === file.hash)) {
			// The working code already shows part of this file.
			const tree = await this.tree(path);
			const next = tree ? focusRead(tree, request, this.task.query(), { tokens: readShare(this.readsInStep, rank), anchors: this.task.anchors(path), skip: verdict.shown }) : undefined;
			if (next) {
				this.metrics.focusedReads++;
				return show(next, `${rangeText(verdict.shown)} is already in the working code above.`);
			}
		}
		const tree = await this.tree(path);
		if (!tree) {
			record([asked], false);
			return output;
		}
		const tokens = readShare(this.readsInStep, rank);
		const anchors = this.task.anchors(path);
		if (verdict.kind === 'again' && !request.symbol && !request.focus) {
			this.metrics.repeatedReads++;
			const next = focusRead(tree, request, this.task.query(), { tokens: Math.max(tokens, 800), anchors, skip: verdict.shown });
			if (next) {
				this.metrics.focusedReads++;
				return show(next);
			}
			record([asked], false);
			return output;
		}
		const view = focusRead(tree, request, this.task.query(), { tokens, anchors });
		if (!view) {
			record([asked], false);
			return verdict.kind === 'cleared' && known ? `${known}\n${output}` : output;
		}
		this.metrics.focusedReads++;
		if (verdict.kind === 'cleared') {
			this.metrics.repeatedReads++;
			return show(view, known);
		}
		return show(view);
	}

	private async edit(name: string, input: Record<string, unknown>, paths: readonly string[]): Promise<void> {
		for (const file of new Set(paths)) {
			const path = this.path(file);
			if (!path) {
				continue;
			}
			const old = this.before.get(path);
			this.before.delete(path);
			this.workspace.changed(path);
			const now = await this.workspace.file(path);
			const range = old && now ? changedRange(old, now.lines) : now && name === 'create_file' ? [1, now.lines.length] as LineRange : undefined;
			const removed = str(input.oldString) ?? str(input.old_string) ?? '';
			const added = str(input.newString) ?? str(input.new_string) ?? '';
			const diff = [removed && `- ${clip(removed, 250)}`, added && `+ ${clip(added, 250)}`].filter(Boolean).join('\n') || name;
			this.task.addEdit({ path, range, diff });
			this.task.refreshFindings(path, now?.lines);
			this.seen.delete(path);
		}
	}

	private search(name: string, input: Record<string, unknown>, output: string): string {
		const query = str(input.query) ?? str(input.question) ?? str(input.symbol) ?? str(input.name) ?? '';
		const hits: Array<{ path: string; line: number }> = [];
		const files = new Set<string>();
		let current: string | undefined;
		const lines = output.split('\n');
		const out: string[] = [];
		let lastSymbol = '';
		for (const [index, line] of lines.entries()) {
			if (line.startsWith('Suggestions from the code index')) {
				out.push(...lines.slice(index));
				break;
			}
			const header = name === 'grep_search' && line.trim() && !/^\d+:/.test(line) && !line.startsWith('Found ') && !line.startsWith('...') ? this.path(line.trim()) : undefined;
			if (header && /\.[A-Za-z0-9]+$/.test(header) && !/\s/.test(header)) {
				current = header;
				lastSymbol = '';
				files.add(header);
				out.push(line);
				continue;
			}
			const match = current ? /^(\d+):(.*)$/.exec(line) : null;
			if (match && current) {
				const number = Number(match[1]);
				hits.push({ path: current, line: number });
				const symbol = this.indexedSymbol(current, number);
				if (symbol && symbol.key !== lastSymbol) {
					out.push(`  [${symbol.key}]`);
					lastSymbol = symbol.key;
				}
				out.push(line);
				continue;
			}
			const inline = /^(.+?\.[A-Za-z0-9]+):(\d+):/.exec(line);
			const inlinePath = inline ? this.path(inline[1]) : undefined;
			if (inline && inlinePath) {
				hits.push({ path: inlinePath, line: Number(inline[2]) });
				files.add(inlinePath);
			}
			out.push(line);
		}
		if (files.size === 0) {
			for (const file of pathsIn(output).slice(0, 12)) {
				const path = this.path(file);
				if (path) {
					files.add(path);
				}
			}
		}
		this.task.addSearch({ query: clip(query, 160), files: [...files].slice(0, 20), hits: hits.slice(0, 60) });
		return name === 'grep_search' ? out.join('\n') : output;
	}

	private indexedSymbol(path: string, line: number): { key: string } | undefined {
		const tree = this.seenTree(path);
		if (tree) {
			const symbol = symbolAt(tree, line);
			return symbol && symbol.kind !== 'lines' ? { key: `${symbol.name} L${symbol.start}-${symbol.end}` } : undefined;
		}
		try {
			const inside = this.workspace.index?.outline(path).filter(item => item.startLine <= line && item.endLine >= line) ?? [];
			const symbol = inside.filter(item => /function|method|constructor|class|component|interface|type/i.test(item.kind)).at(-1) ?? inside[0];
			return symbol ? { key: `${symbol.name} L${symbol.startLine}-${symbol.endLine}` } : undefined;
		} catch {
			return undefined;
		}
	}

	private locate(sentence: string, recent: readonly string[]): Omit<Finding, 'text' | 'step'> | undefined {
		const candidates = [...new Set([...recent, ...this.task.taskPaths()])];
		const named = pathsIn(sentence).map(file => candidates.find(path => path === file || path.endsWith(`/${file}`)) ?? this.path(file)).find(Boolean);
		for (const name of identifiers(sentence)) {
			for (const path of named ? [named] : candidates) {
				const tree = this.seenTree(path);
				const symbol = tree ? findSymbol(tree, name) : undefined;
				if (symbol && symbol.name === name) {
					const range: LineRange = [symbol.start, symbol.end];
					return { path, symbol: name, range, hash: findingHash(tree!.lines, range) };
				}
			}
		}
		const path = named ?? (recent.length === 1 ? recent[0] : undefined);
		if (!path) {
			return undefined;
		}
		const tree = this.seenTree(path);
		const range = this.task.reads.of(path).at(-1)?.ranges[0];
		return { path, range, symbol: range ? symbolName(tree, range[0]) : undefined, hash: tree ? findingHash(tree.lines, range) : undefined };
	}

	/** Replies of earlier turns are not read again. */
	skip(messages: readonly Message[]): void {
		for (const message of messages) {
			if (message.role === 'assistant') {
				this.captured.add(replyKey(message));
			}
		}
	}

	/** Saves what the agent concluded in its replies. Each reply is read once. */
	observe(messages: readonly Message[], reasoning: (message: Message) => string = () => ''): void {
		this.batch(() => this.observeAll(messages, reasoning));
	}

	private observeAll(messages: readonly Message[], reasoning: (message: Message) => string): void {
		let recent: string[] = [];
		let justRead: string[] = [];
		for (const message of messages) {
			if (message.role !== 'assistant') {
				continue;
			}
			const key = replyKey(message);
			if (!this.captured.has(key)) {
				this.captured.add(key);
				const text = [reasoning(message), message.content].filter(Boolean).join('\n');
				const before = this.task.findings.length;
				this.task.capture(text, sentence => this.locate(sentence, recent));
				// The one sentence the agent writes after reading.
				const note = message.content.trim().split('\n')[0];
				if (justRead.length > 0 && this.task.findings.length === before && note.length >= 30 && note.length <= 300 && !/^(?:now|next|let me|i'?ll|i will|reading|checking|looking)\b/i.test(note)) {
					const place = this.locate(note, justRead);
					if (place && identifiers(note).length > 0) {
						this.task.addFinding({ ...place, text: note });
					}
				}
			}
			const read = (message.toolCalls ?? []).filter(call => canonicalToolName(call.name) === 'read_file')
				.map(call => { const input = asRecord(call.input); return this.path(str(input.filePath) ?? str(input.path)); })
				.filter((path): path is string => !!path);
			if (read.length > 0) {
				recent = read;
			}
			justRead = read;
		}
	}

	async remember(input: unknown): Promise<string> {
		const record = asRecord(input);
		const text = str(record.text);
		if (!text) {
			return 'remember_task needs a text.';
		}
		const path = this.path(str(record.filePath));
		if (record.kind === 'decision') {
			this.task.addDecision(text, path);
			return 'Decision saved.';
		}
		if (!path) {
			return 'A finding needs a file path.';
		}
		const tree = await this.tree(path);
		const name = str(record.symbol);
		const symbol = tree && name ? findSymbol(tree, name) : undefined;
		const range: LineRange | undefined = symbol ? [symbol.start, symbol.end] : undefined;
		this.task.addFinding({ text, path, symbol: symbol?.name ?? name, range, hash: tree ? findingHash(tree.lines, range) : undefined });
		return 'Finding saved.';
	}

	/**
	 * Whether the lines an edit touches are in the prompt. Undefined when the memory cannot tell,
	 * so the file-level check decides.
	 */
	async editCovered(file: string, input: unknown): Promise<boolean | undefined> {
		const path = this.path(file);
		const cached = path ? await this.workspace.file(path) : undefined;
		if (!path || !cached) {
			return undefined;
		}
		const entries = this.task.reads.of(path);
		if (entries.length === 0) {
			return undefined;
		}
		const record = asRecord(input);
		const olds = [record, ...['replacements', 'edits'].flatMap(key => Array.isArray(record[key]) ? (record[key] as unknown[]).map(asRecord) : [])]
			.filter(item => item === record || !str(item.filePath) || this.path(str(item.filePath)) === path)
			.map(item => str(item.oldString) ?? str(item.old_string) ?? str(item.old))
			.filter((item): item is string => !!item);
		if (olds.length === 0) {
			return entries.some(entry => entry.callId === undefined && entry.hash === cached.hash) ? true : undefined;
		}
		const ranges = olds.map(old => findLines(cached.lines, old));
		if (ranges.some(range => !range)) {
			return undefined;
		}
		if (ranges.every(range => this.task.reads.shows(path, cached.hash, range!))) {
			return true;
		}
		// Only a focused read of this version is a reason to ask for more.
		const focused = entries.some(entry => entry.hash === cached.hash && entry.focused && this.task.reads.inContext(entry));
		const whole = entries.some(entry => entry.hash === cached.hash && !entry.focused && this.task.reads.inContext(entry));
		return focused && !whole ? false : undefined;
	}

	/** With `minSavedTokens`, a batch that frees less is dropped before any read is marked as cleared. */
	clearing(messages: readonly Message[], already: ReadonlySet<string>, minSavedTokens = 0): Clearing {
		const plan = planClearing(messages, this.task, this.workspace.root, already);
		if (plan.savedTokens < minSavedTokens) {
			return { results: new Map(), reasoning: new Set(), savedTokens: plan.savedTokens };
		}
		for (const id of plan.results.keys()) {
			this.task.reads.clear(id);
		}
		this.metrics.clearedResults += plan.results.size;
		this.metrics.savedTokens += plan.savedTokens;
		return plan;
	}

	/** The text that replaces the summary, or undefined when too little is known. */
	async summary(limit: number, includeRequest: boolean): Promise<string | undefined> {
		if (!this.task.usable) {
			return undefined;
		}
		return this.timed(async () => {
			const brake = this.task.step - this.lastCompaction <= 5;
			this.lastCompaction = this.task.step;
			const budget = contextBudget(limit);
			this.task.reads.dropWorkingCode();
			this.stepCode = undefined;
			await this.refresh();
			this.working = await buildWorkingCode(this.workspace, this.task, brake ? Math.floor(budget.code / 2) : budget.code);
			this.workingStep = this.task.currentStep?.text ?? '';
			for (const item of this.working.shown) {
				this.task.reads.add({ path: item.path, ranges: item.ranges, hash: item.hash, step: this.task.step, focused: true });
			}
			this.metrics.memoryCompactions++;
			const summary = memorySummary(this.task, this.working, budget, { includeRequest, brake });
			// Only the fact that working code is shown matters afterwards.
			this.working = { ...this.working, text: '', shown: [] };
			return summary;
		});
	}

	/** True when the current step changed since the working code was chosen. */
	get stepChanged(): boolean {
		return this.working !== undefined && (this.task.currentStep?.text ?? '') !== this.workingStep;
	}

	/** The task state for the end of the prompt. */
	tail(): string {
		const state = this.task.brief();
		const code = this.stepCode?.text ? `Code for this step:\n${this.stepCode.text}` : '';
		const body = [state, code].filter(Boolean).join('\n');
		return body ? `[Task state]\n${body}` : '';
	}

	/** Chooses new working code when the current step changed. */
	async followStep(limit: number): Promise<void> {
		if (!this.stepChanged) {
			return;
		}
		await this.timed(async () => {
			this.workingStep = this.task.currentStep?.text ?? '';
			for (const item of this.stepCode?.shown ?? []) {
				this.task.reads.dropWorkingCode(item.path, item.ranges);
			}
			this.stepCode = await buildWorkingCode(this.workspace, this.task, Math.floor(contextBudget(limit).code / 4));
			for (const item of this.stepCode.shown) {
				this.task.reads.add({ path: item.path, ranges: item.ranges, hash: item.hash, step: this.task.step, focused: true });
			}
		});
	}

	/** Marks findings stale whose files changed outside this chat. */
	async refresh(): Promise<void> {
		for (const path of new Set(this.task.findings.flatMap(item => item.path && item.hash ? [item.path] : []))) {
			this.task.refreshFindings(path, (await this.workspace.file(path))?.lines);
		}
	}

	trim(): void {
		this.task.trim();
		this.seen.clear();
		this.before.clear();
	}

	/**
	 * Takes a finished subagent's findings and reads. The reads are marked cleared, because this
	 * agent has not seen the lines. A later read then returns the focused view, and the lines do
	 * not count as shown before an edit.
	 */
	adoptHandoff(findings: readonly { text: string; path?: string; symbol?: string }[], reads: readonly ReadEntry[]): void {
		for (const finding of findings) {
			this.task.addFinding(finding);
		}
		for (const entry of reads) {
			this.task.reads.add({ ...entry, callId: `handoff:${entry.callId ?? entry.path}`, cleared: true, focused: true });
		}
	}

	/** Drops the working code when it is no longer in the prompt. */
	forgetWorkingCode(): void {
		this.working = undefined;
		this.stepCode = undefined;
		this.task.reads.dropWorkingCode();
	}
}
