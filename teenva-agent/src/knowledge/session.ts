/**
 * One knowledge session (K4b): everything the runtime and the editor need from the knowledge service for one chat
 * session, behind a small surface. Both prompt paths (the standalone runtime and the VS Code chat integration) use this
 * class, so they behave the same.
 *
 *   refresh()        stack detection, digest; cheap and cached (re-read only when a manifest changes)
 *   systemBlock()    protocol + digest for the system prompt; stable within a session
 *   turnKnowledge()  starts the per-turn query (parallel with prompt assembly); renderTurn() reads it
 *   afterTool()      text to append to a tool result: glob attach, detector findings; records the ledger
 *   finishChecklist() the advice-only checklist, once per task
 *
 * With mode `off`, or when no service is available, every method returns an empty value and no work is done.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { KnowledgeDetector, KnowledgeService, KnowledgeStack } from './api.ts';
import { attachableFile, attachGuidance } from './attach.ts';
import { DetectorSession } from './detectors/run.ts';
import { buildFinishChecklist, openFindingsNote, type ChecklistFinding } from './finish-check.ts';
import { RulesLedger } from './ledger.ts';
import { BEST_PRACTICES_TOOL, buildSystemKnowledge, knowledgeBudgets, type KnowledgeBudgets, type KnowledgeInjectionMode } from './protocol.ts';
import { currentKnowledgeService } from './provider.ts';
import { renderTurnBlock, startTurnQuery, turnRoom, TurnKnowledge, type TurnBlock, type TurnQueryInput } from './turn.ts';
import { canonicalToolName } from '../verification.ts';
import { workspaceSessionsDir } from '../workspace-state.ts';

export interface StackInputs {
	files: string[];
	manifests: Record<string, string>;
	/** Changes when a manifest is added, removed or edited. */
	signature: string;
}

/** Where a host keeps the ledger of a session: next to the history file. */
export function knowledgeStatePath(workspaceRoot: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(workspaceRoot), `${sessionId}.knowledge.json`);
}

/** @deprecated Use `knowledgeStatePath`. Kept so older call sites still name the ledger. */
export function knowledgeStateRelative(sessionId: string): string {
	return `${sessionId}.knowledge.json`;
}

export type ToolKind = 'read' | 'edit' | 'search' | 'other';

const READ_TOOLS = new Set(['read_file', 'read_files']);
const EDIT_TOOLS = new Set(['create_file', 'replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file', 'apply_patch', 'edit_notebook_file', 'edit', 'write_file']);
const SEARCH_TOOLS = new Set(['grep_search', 'semantic_search', 'file_search', 'search']);

export function classifyTool(name: string): ToolKind {
	const canonical = canonicalToolName(name);
	if (READ_TOOLS.has(canonical)) {
		return 'read';
	}
	if (EDIT_TOOLS.has(canonical)) {
		return 'edit';
	}
	return SEARCH_TOOLS.has(canonical) ? 'search' : 'other';
}

export interface ToolResultInfo {
	toolName: string;
	/** Workspace-relative or absolute paths the call read or changed. */
	paths: readonly string[];
	failed: boolean;
	/** The tool's text, used to learn which rules a `best_practices` call showed. */
	output?: string;
	/** File text, for detectors. Absent hosts read from disk. */
	readText?: (relPath: string) => Promise<string | undefined>;
	sizeOf?: (relPath: string) => number | undefined;
}

export interface KnowledgeSessionOptions {
	/** Defaults to `currentKnowledgeService()`. */
	service?: KnowledgeService;
	mode?: KnowledgeInjectionMode;
	/** The model's input window in tokens. */
	window?: number;
	/** Whether the host offers `best_practices`. Chooses the protocol variant. Left out: the block waits for `setHasTool`. */
	hasTool?: boolean;
	workspaceRoot: string;
	/** Reads the workspace for stack detection. `known` is the signature of the last read; matching manifests may then be left out. */
	stackInputs?: (known?: string) => Promise<StackInputs>;
	explicitStack?: Partial<KnowledgeStack>;
	ledger?: RulesLedger;
}

const RULE_ID = /\[([A-Z0-9]+(?:-[A-Z0-9]+)+)\]/g;
const REFRESH_INTERVAL_MS = 5_000;
const MAX_TURN_HANDLES = 8;

const EMPTY_STACK: KnowledgeStack = { languages: [], frameworks: [], domains: [] };

export class KnowledgeSession {
	readonly ledger: RulesLedger;
	readonly mode: KnowledgeInjectionMode;
	readonly window: number;
	readonly budgets: KnowledgeBudgets;
	readonly detectors: DetectorSession;
	readonly workspaceRoot: string;
	private readonly svc: KnowledgeService | undefined;
	private readonly readStack: (known?: string) => Promise<StackInputs>;
	private readonly explicitStack: Partial<KnowledgeStack> | undefined;
	private tool: boolean | undefined;
	private currentStack: KnowledgeStack = EMPTY_STACK;
	private signature: string | undefined;
	private stackKnown = false;
	private checkedAt = 0;
	private block = '';
	/** The block has to be (re)built: the stack or the protocol variant changed. */
	private stale = false;
	private ignoredDirs: Set<string> | undefined;
	private readonly turns = new Map<string, TurnKnowledge>();
	private readonly rendered = new WeakMap<TurnKnowledge, Promise<TurnBlock>>();
	private checklistKey: string | undefined;
	/** Injected-token numbers of the last build, for tests and the report. */
	lastTokens = { protocol: 0, digest: 0, turn: 0 };

	constructor(options: KnowledgeSessionOptions) {
		this.mode = options.mode ?? 'on';
		this.svc = this.mode === 'off' ? undefined : options.service ?? currentKnowledgeService();
		this.window = options.window && options.window > 0 ? options.window : 128_000;
		this.budgets = knowledgeBudgets(this.window);
		this.tool = options.hasTool;
		this.workspaceRoot = options.workspaceRoot;
		this.ledger = options.ledger ?? new RulesLedger();
		this.explicitStack = options.explicitStack;
		this.readStack = options.stackInputs ?? ((known?: string) => fsStackInputs(options.workspaceRoot, known));
		const service = this.svc;
		this.detectors = new DetectorSession(() => (this.mode === 'on' && service ? detectorsOf(service) : []));
	}

	/** True when the service is available and the mode is not `off`. */
	get active(): boolean {
		return this.svc !== undefined && this.mode !== 'off';
	}

	/** True for mode `on`: per-turn rules, glob attach, detectors and the finish checklist. */
	get full(): boolean {
		return this.svc !== undefined && this.mode === 'on';
	}

	get service(): KnowledgeService | undefined {
		return this.svc;
	}

	get stack(): KnowledgeStack {
		return this.currentStack;
	}

	/** Tells the session whether the host offers `best_practices`. A change rebuilds the system block once. */
	setHasTool(value: boolean): void {
		if (value !== this.tool) {
			this.tool = value;
			this.stale = true;
			this.checkedAt = 0;
		}
	}

	get hasTool(): boolean {
		return this.tool === true;
	}

	/** Detects the stack and builds the system block on first use; afterwards only when a manifest changed. Never throws. */
	async refresh(force = false): Promise<void> {
		const service = this.svc;
		if (!service || this.mode === 'off') {
			return;
		}
		const now = Date.now();
		if (!force && !this.stale && this.stackKnown && now - this.checkedAt < REFRESH_INTERVAL_MS) {
			return;
		}
		this.checkedAt = now;
		try {
			const inputs = await this.readStack(this.stackKnown ? this.signature : undefined);
			if (!this.stackKnown || inputs.signature !== this.signature) {
				this.signature = inputs.signature;
				this.currentStack = service.detectStack({ files: inputs.files, manifests: inputs.manifests, explicit: this.explicitStack });
				this.stackKnown = true;
				this.stale = true;
			}
		} catch {
			if (!this.stackKnown) {
				this.stackKnown = true;
				this.stale = true;
			}
		}
		if (this.stale && this.tool !== undefined) {
			this.stale = false;
			this.buildBlock();
		}
	}

	private buildBlock(): void {
		const built = buildSystemKnowledge({ service: this.svc, stack: this.currentStack, window: this.window, hasTool: this.tool === true });
		this.block = built.text;
		this.lastTokens = { ...this.lastTokens, protocol: built.tokens.protocol, digest: built.tokens.digest };
		this.ledger.recordShown(built.digestIds, 'digest');
	}

	/** Protocol and digest, or an empty string. Call `refresh()` first. */
	systemBlock(): string {
		return this.active ? this.block : '';
	}

	/**
	 * Starts (or returns) the per-turn query for `key` (one key per user message). Mode `on` only. The query runs on its
	 * own; read the result with `renderTurn`.
	 */
	turnKnowledge(key: string, input: TurnQueryInput, signal?: AbortSignal): TurnKnowledge {
		const service = this.svc;
		if (!service || this.mode !== 'on') {
			return TurnKnowledge.skipped();
		}
		const known = this.turns.get(key);
		if (known) {
			return known;
		}
		this.ledger.nextTurn();
		this.checklistKey = undefined;
		const handle = startTurnQuery({ service, stack: this.currentStack, ledger: this.ledger, budgets: this.budgets, signal }, input);
		this.turns.set(key, handle);
		if (this.turns.size > MAX_TURN_HANDLES) {
			const oldest = this.turns.keys().next().value;
			if (oldest !== undefined) {
				this.turns.delete(oldest);
			}
		}
		return handle;
	}

	/**
	 * The per-turn block for `handle`, trimmed to what is left of the shared budget after `preTokens` of pre-retrieval.
	 * The same handle always renders the same text (and is recorded in the ledger once), so the prompt stays stable
	 * across the tool rounds of a turn.
	 */
	renderTurn(handle: TurnKnowledge, preTokens = 0): Promise<TurnBlock> {
		let pending = this.rendered.get(handle);
		if (!pending) {
			pending = handle.result().then(result => {
				const block = renderTurnBlock(result, turnRoom(this.budgets, this.window, preTokens), this.budgets.turnMaxRules, this.ledger.shownSet());
				if (block.text) {
					this.ledger.recordShown(block.ruleIds, 'turn');
					this.ledger.counters.turnBlocks++;
					this.lastTokens = { ...this.lastTokens, turn: block.tokens };
				}
				return block;
			}, () => ({ text: '', ruleIds: [], tokens: 0 }));
			this.rendered.set(handle, pending);
		}
		return pending;
	}

	/**
	 * Text to append to a tool result (it starts with a blank line when not empty): the rules for the file that was read or
	 * edited, then findings of the detectors for an edit. Also keeps the ledger (changed files, rules a tool showed).
	 */
	async afterTool(info: ToolResultInfo): Promise<string> {
		const service = this.svc;
		if (!service || this.mode === 'off') {
			return '';
		}
		if (canonicalToolName(info.toolName) === BEST_PRACTICES_TOOL || info.toolName.endsWith(BEST_PRACTICES_TOOL)) {
			this.noteToolRules(info.output ?? '');
			return '';
		}
		if (info.failed) {
			return '';
		}
		const kind = classifyTool(info.toolName);
		if (kind === 'other') {
			return '';
		}
		const files = this.relativeFiles(info.paths);
		if (kind === 'edit') {
			for (const file of files) {
				this.ledger.recordChanged(file);
			}
		}
		if (this.mode !== 'on') {
			return '';
		}
		const attachFiles = kind === 'search' && files.length !== 1 ? [] : files;
		const parts: string[] = [];
		const attach = attachGuidance({
			service,
			ledger: this.ledger,
			stack: this.currentStack,
			budgets: this.budgets,
			files: attachFiles,
			sizeOf: info.sizeOf ?? (rel => this.sizeOnDisk(rel)),
			ignoredDirs: this.gitignoredDirs(),
		});
		if (attach) {
			parts.push(attach);
		}
		if (kind !== 'search' && this.detectors.active) {
			const findings = await this.runDetectors(kind, files, info);
			if (findings) {
				parts.push(`\n\n${findings}`);
			}
		}
		return parts.join('');
	}

	private async runDetectors(kind: ToolKind, files: readonly string[], info: ToolResultInfo): Promise<string> {
		const lines: string[] = [];
		for (const file of files.slice(0, 3)) {
			if (!attachableFile(file, this.gitignoredDirs()) || !this.detectors.wants(file)) {
				continue;
			}
			const size = info.sizeOf?.(file) ?? this.sizeOnDisk(file);
			if (size !== undefined && size > 512 * 1024) {
				continue;
			}
			let text: string | undefined;
			try {
				text = await (info.readText ?? (rel => this.readFromDisk(rel)))(file);
			} catch {
				text = undefined;
			}
			if (text === undefined) {
				continue;
			}
			if (kind === 'read') {
				this.detectors.baseline(file, text);
				continue;
			}
			const report = this.detectors.check(file, text);
			if (report.text) {
				lines.push(report.text);
				this.ledger.counters.detectorFindings += report.fresh.length;
			}
		}
		return lines.join('\n');
	}

	/** Rules a `best_practices` call put in front of the model count as shown. */
	noteToolRules(output: string): void {
		const ids = new Set<string>();
		for (const match of output.matchAll(RULE_ID)) {
			ids.add(match[1]);
		}
		this.ledger.recordShown(ids, 'tool');
	}

	/** What the user sees below a finished answer: the problems the edits brought in, or undefined. */
	openFindings(): string | undefined {
		return this.svc && this.mode === 'on' ? openFindingsNote(this.detectors.introduced()) : undefined;
	}

	/**
	 * For the model, together with a refused finish. The advice-only checklist for the files changed in this task, or undefined. Once per task: `key` names the task (the
	 * standalone runtime has one task per run; the editor passes the turn key). Counts "checklist shown" in the ledger.
	 */
	finishChecklist(options: { key?: string; changedFiles?: readonly string[] } = {}): string | undefined {
		const service = this.svc;
		if (!service || this.mode !== 'on') {
			return undefined;
		}
		const key = options.key ?? 'run';
		if (this.checklistKey === key) {
			return undefined;
		}
		const changed = new Set<string>(this.ledger.changedFiles());
		for (const file of this.relativeFiles(options.changedFiles ?? [])) {
			changed.add(file);
		}
		const findings: ChecklistFinding[] = this.detectors.introduced();
		const checklist = buildFinishChecklist({
			service,
			ledger: this.ledger,
			stack: this.currentStack,
			changedFiles: [...changed],
			findings,
			tool: this.tool ? BEST_PRACTICES_TOOL : undefined,
		});
		if (!checklist) {
			return undefined;
		}
		this.checklistKey = key;
		this.ledger.counters.checklistShown++;
		return checklist.text;
	}

	toJSON(): { ledger: unknown; detectors: unknown } {
		return { ledger: this.ledger.toJSON(), detectors: this.detectors.toJSON() };
	}

	restore(data: unknown): void {
		if (!data || typeof data !== 'object') {
			return;
		}
		const record = data as { ledger?: unknown; detectors?: unknown };
		this.ledger.restore(record.ledger);
		this.detectors.restore(record.detectors);
	}

	private relativeFiles(paths: readonly string[]): string[] {
		const out: string[] = [];
		for (const raw of paths) {
			if (typeof raw !== 'string' || !raw) {
				continue;
			}
			let rel = raw.replace(/\\/g, '/');
			if (path.isAbsolute(raw)) {
				const inside = path.relative(this.workspaceRoot, raw).replace(/\\/g, '/');
				if (inside.startsWith('..') || path.isAbsolute(inside)) {
					continue;
				}
				rel = inside;
			}
			rel = rel.replace(/^\.\//, '');
			if (rel && !out.includes(rel)) {
				out.push(rel);
			}
		}
		return out;
	}

	private sizeOnDisk(rel: string): number | undefined {
		try {
			return fs.statSync(path.join(this.workspaceRoot, rel)).size;
		} catch {
			return undefined;
		}
	}

	private async readFromDisk(rel: string): Promise<string | undefined> {
		try {
			return await fs.promises.readFile(path.join(this.workspaceRoot, rel), 'utf8');
		} catch {
			return undefined;
		}
	}

	/** Directory names a root `.gitignore` lists as plain entries (`build/`, `/tmp`, `generated`). Read once. */
	private gitignoredDirs(): ReadonlySet<string> {
		if (!this.ignoredDirs) {
			this.ignoredDirs = new Set<string>();
			try {
				const text = fs.readFileSync(path.join(this.workspaceRoot, '.gitignore'), 'utf8');
				for (const line of text.split(/\r?\n/)) {
					const entry = line.trim().replace(/^\//, '').replace(/\/$/, '');
					if (entry && !entry.startsWith('#') && !entry.startsWith('!') && /^[\w.-]+$/.test(entry) && !entry.includes('.')) {
						this.ignoredDirs.add(entry);
					}
				}
			} catch {
				// No .gitignore: only the built-in list applies.
			}
		}
		return this.ignoredDirs;
	}
}

function detectorsOf(service: KnowledgeService): readonly KnowledgeDetector[] {
	try {
		return service.detectors?.() ?? [];
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------------------------------------------------------
// stack inputs from disk
// ---------------------------------------------------------------------------------------------------------------

const MANIFEST = /^(?:package\.json|tsconfig\.json|pyproject\.toml|setup\.py|setup\.cfg|pipfile|requirements[\w.-]*\.(?:txt|in)|go\.mod|cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|composer\.json|gemfile|package\.swift|[\w.-]+\.csproj)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'out', 'target', '.venv', 'venv', '__pycache__', '.next', '.nuxt', 'coverage', '.tox', '.teenva', '.cache']);
const MAX_WALK_FILES = 800;
const MAX_WALK_DEPTH = 3;
const MAX_MANIFEST_BYTES = 64 * 1024;

/** A bounded walk of the workspace (depth 3, 800 files) for stack detection. Never throws; an unreadable root gives nothing. */
export async function fsStackInputs(root: string, known?: string): Promise<StackInputs> {
	const files: string[] = [];
	const manifests: Array<{ rel: string; mtime: number; size: number }> = [];
	const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: '', depth: 0 }];
	while (queue.length > 0 && files.length < MAX_WALK_FILES) {
		const next = queue.shift();
		if (!next) {
			break;
		}
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(next.dir, { withFileTypes: true });
		} catch {
			continue;
		}
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const rel = next.rel ? `${next.rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name) && (!entry.name.startsWith('.') || entry.name === '.github') && next.depth < MAX_WALK_DEPTH) {
					queue.push({ dir: path.join(next.dir, entry.name), rel, depth: next.depth + 1 });
				}
			} else if (entry.isFile()) {
				files.push(rel);
				if (next.depth <= 2 && MANIFEST.test(entry.name)) {
					try {
						const stat = await fs.promises.stat(path.join(next.dir, entry.name));
						if (stat.size <= MAX_MANIFEST_BYTES) {
							manifests.push({ rel, mtime: Math.floor(stat.mtimeMs), size: stat.size });
						}
					} catch {
						// A file that vanished between readdir and stat is ignored.
					}
				}
			}
		}
	}
	const signature = manifests.map(manifest => `${manifest.rel}:${manifest.mtime}:${manifest.size}`).sort().join(';');
	if (known !== undefined && known === signature) {
		return { files: [], manifests: {}, signature };
	}
	const contents: Record<string, string> = {};
	for (const manifest of manifests) {
		try {
			contents[manifest.rel] = await fs.promises.readFile(path.join(root, manifest.rel), 'utf8');
		} catch {
			// Unreadable manifest: skipped.
		}
	}
	return { files, manifests: contents, signature };
}
