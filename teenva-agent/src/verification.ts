import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RenameLedger, publishRenameLedger, renameHint } from './rename-check.ts';
import { remoteJson, remoteText, type RemoteClient } from './remote.ts';
import type { MessageImage, TeenvaHost } from './types.ts';
import { writtenPaths } from './workspace-boundary.ts';
import { designSpecPath } from './workspace-state.ts';

/**
 * Tracks whether the model checked its own work. Three problems come from skipping that:
 * the model says "fixed" when it never ran anything, it keeps editing after two failed checks
 * without looking again, and it applies a fuzzy edit to a file it never read.
 *
 * The tracker is pure. The editor loop feeds it each tool call and result, asks it before an
 * edit runs, and asks it once more when the model is about to stop. The host reads the disk and
 * passes the content states in, so a tracker without a disk still works.
 */

const ALIASES: Record<string, string> = {
	copilot_readFile: 'read_file',
	copilot_getErrors: 'get_errors',
	copilot_replaceString: 'replace_string_in_file',
	copilot_multiReplaceString: 'multi_replace_string_in_file',
	copilot_insertEdit: 'insert_edit_into_file',
	copilot_applyPatch: 'apply_patch',
	copilot_createFile: 'create_file',
	copilot_editNotebook: 'edit_notebook_file',
	copilot_findTextInFiles: 'grep_search',
	copilot_searchCodebase: 'semantic_search',
	copilot_listCodeUsages: 'vscode_listCodeUsages',
	copilot_runInTerminal: 'run_in_terminal',
};

const EDIT_TOOLS = new Set([
	'create_file', 'replace_string_in_file', 'multi_replace_string_in_file',
	'insert_edit_into_file', 'apply_patch', 'edit_notebook_file',
	// Harness and CLI names.
	'edit', 'delete_file',
]);
/** Fuzzy edits that do not fail when the model guessed the file's content. Exact replaces fail by themselves. */
const FUZZY_EDIT_TOOLS = new Set(['insert_edit_into_file', 'apply_patch']);
const READ_TOOLS = new Set(['read_file', 'read_files']);
const EXPLORE_TOOLS = new Set(['grep_search', 'semantic_search', 'file_search', 'list_dir', 'vscode_listCodeUsages', 'search', 'search_workspace_symbols']);
const DIAGNOSTIC_TOOLS = new Set(['get_errors']);
const TEST_TOOLS = new Set(['runTests', 'run_task', 'create_and_run_task', 'run_tests']);
const TERMINAL_TOOLS = new Set(['run_in_terminal', 'run_terminal']);

/** Every tool the model could use to check a change. Used to skip the nudge when none exists. */
export const CHECK_TOOL_NAMES: ReadonlySet<string> = new Set([...DIAGNOSTIC_TOOLS, ...TEST_TOOLS, ...TERMINAL_TOOLS]);

/** Shell commands that search the code. They count as looking up usages. */
const SEARCH_COMMAND = /(?:^|[\s;&|(])(?:rg|grep|egrep|ag|ack|fd|find)\b|\bgit\s+grep\b/;

const DOC_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc']);

const CHECK_COMMAND = /(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|tsc|check|compile)\b|\b(?:pytest|jest|vitest|mocha|tsc|eslint|stylelint|ruff|mypy|flake8|pylint|tox|phpunit|rspec|gradle|gradlew|mvn|make|ctest|rustc)\b|\b(?:cargo|go|dotnet|swift|zig)\s+(?:test|build|check|vet|clippy)\b|\bnode\s+(?:--[\w-]+\s+)*--test\b|\bpython3?\s+-m\s+(?:pytest|unittest|mypy|ruff)\b|\bnpx\s+(?:tsc|vitest|jest|eslint|stylelint)\b|\bprettier\s+(?:-\S+\s+)*--check\b/i;
const FAILURE_TEXT = /\bExit code:\s*[1-9]\d*|\bexit(?:ed with)? code[: ]+[1-9]\d*|\bexit [1-9]\d*\b|\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing)\b|(?:^|\n)\s*(?:FAIL|FAILED|ERROR)\b|\berror TS\d+|\bTraceback \(most recent call last\)|\bAssertionError\b|\bSyntaxError\b|\bCannot find module\b|\bBUILD FAILED\b|\bcompilation failed\b/i;

/** Marks the two stop nudges so the harness can count how often the loop pushed back. */
const VERIFY_NUDGE_UNCHECKED = 'but have not checked the change since.';
const VERIFY_NUDGE_FAILED = 'The last check failed and the change is not done.';
const VERIFY_NUDGE_TESTS = 'but the project\'s tests have not passed since.';

/** True for the text `stopNudge` sends (also inside a `finish refused:` tool result). */
export function isVerifyNudge(text: string): boolean {
	return text.includes(VERIFY_NUDGE_UNCHECKED) || text.includes(VERIFY_NUDGE_FAILED) || text.includes(VERIFY_NUDGE_TESTS);
}

/** On unless `TEENVA_VERIFY_NUDGE` is `0`, `off`, `false` or `no`. An explicit `guards.verify` wins over this. */
export function verifyNudgeEnabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_VERIFY_NUDGE ?? '').trim());
}

/** Caps verify nudges per turn. `TEENVA_VERIFY_MAX_NUDGES` raises the default for long harness runs. */
export function verifyMaxNudges(env: Record<string, string | undefined> = process.env): number {
	const raw = (env.TEENVA_VERIFY_MAX_NUDGES ?? '').trim();
	if (!raw) {
		return VerificationTracker.MAX_NUDGES;
	}
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 20) : VerificationTracker.MAX_NUDGES;
}

/** When set, the model may not finish while code changed and no passing build or typecheck ran since the last edit. */
export function requirePassingBuildCheck(env: Record<string, string | undefined> = process.env): boolean {
	return /^(1|true|yes|on)$/i.test((env.TEENVA_REQUIRE_PASSING_CHECK ?? '').trim());
}

const VERIFY_NUDGE_BUILD = 'You cannot finish yet: the project build or type check has not passed since your last code edits.';

export function canonicalToolName(name: string): string {
	return ALIASES[name] ?? name;
}

/** True when the command looks like a test, build, lint, or type check. */
export function isCheckCommand(command: string): boolean {
	return CHECK_COMMAND.test(command);
}

/** True for a tool call that edits files or checks them, not one that looks something up. */
export function isEditOrCheck(rawName: string, input: unknown): boolean {
	const name = canonicalToolName(rawName);
	return EDIT_TOOLS.has(name) || checkKind(name, toolInput(input)) !== undefined;
}

/** What a build-class check was: a build, a type check, the editor diagnostics, or a test run. */
export type BuildKind = 'build' | 'typecheck' | 'diagnostics' | 'test';

/** Where the last build-class check stands. `ok` is undefined when no check ran or an edit came after it (`stale`). */
export interface BuildStatus {
	ok: boolean | undefined;
	kind: BuildKind | undefined;
	/** Clipped command text for a terminal check. Never written to the metrics line. */
	command?: string;
	/** `Date.now()` when the check finished. */
	at?: number;
	/** True when a code edit came after the last check, so the result no longer describes the code. */
	stale: boolean;
}

/** On unless `TEENVA_BUILD_TRACKING` is `0`, `off`, `false` or `no`. Turns off `buildOk` in the metrics lines. */
export function buildTrackingEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_BUILD_TRACKING ?? '').trim());
}

const BUILD_ONLY_COMMAND = /(?:^|[\s;&|(])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|bundle|dist|package)\b|(?:vite|webpack|rollup|esbuild|parcel|next|nuxt|turbo|tsup)\s+build\b|webpack\b|cargo\s+(?:build|b)\b|go\s+build\b|(?:dotnet|swift|zig)\s+build\b|rustc\b|mvn\s+(?:-\S+\s+)*(?:clean\s+)?(?:compile|package|install|verify)\b|(?:\.\/)?gradlew?\s+(?:-\S+\s+)*(?:clean\s+)?(?:build|assemble|compile\w*)\b|make\b(?!\s+(?:-\S+\s+)*(?:test|tests|check|lint|clean|install)\b)|python3?\s+-m\s+(?:compileall|py_compile)\b)/i;
const TSC_COMMAND = /(?:^|[\s;&|(])(?:npx\s+(?:--no-install\s+|-y\s+)?)?(?:vue-)?tsc\b/i;
const TYPECHECK_ONLY_COMMAND = /(?:^|[\s;&|(])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|type-check|check-types|tsc|check)\b|(?:npx\s+)?(?:mypy|pyright|basedpyright)\b|cargo\s+(?:check|clippy)\b|go\s+vet\b|python3?\s+-m\s+(?:mypy|pyright)\b)/i;
const LINT_ONLY_COMMAND = /(?:^|[\s;&|(])(?:(?:npx\s+)?(?:eslint|stylelint|ruff|flake8|pylint|prettier)\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint\b)/i;

/** Classify a shell command as a build, a type check or a test run. Undefined for lint and unrelated commands. */
export function classifyBuildCommand(command: string): 'build' | 'typecheck' | 'test' | undefined {
	if (BUILD_ONLY_COMMAND.test(command)) {
		return 'build';
	}
	if (TSC_COMMAND.test(command)) {
		return /--noEmit\b/.test(command) ? 'typecheck' : 'build';
	}
	if (TYPECHECK_ONLY_COMMAND.test(command)) {
		return 'typecheck';
	}
	if (isCheckCommand(command) && !LINT_ONLY_COMMAND.test(command)) {
		return 'test';
	}
	return undefined;
}

const NOT_RUN_TEXT = /\b(?:not approved|declined|denied|cancell?ed|was blocked|blocked by|refused|not allowed)\b/i;

interface BuildCheck {
	ok: boolean;
	kind: BuildKind;
	command?: string;
	at: number;
	/** Count of code edits when the check finished. A larger count later means the result is stale. */
	editSeq: number;
}

export type CheckKind = 'diagnostics' | 'tests' | 'command';

function toolInput(input: unknown): Record<string, unknown> {
	if (typeof input === 'string') {
		try {
			const parsed = JSON.parse(input) as unknown;
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}
	return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function checkKind(name: string, input: Record<string, unknown>): CheckKind | undefined {
	if (DIAGNOSTIC_TOOLS.has(name)) {
		return 'diagnostics';
	}
	if (TEST_TOOLS.has(name)) {
		return 'tests';
	}
	if (TERMINAL_TOOLS.has(name) && typeof input.command === 'string' && (isCheckCommand(input.command) || classifyBuildCommand(input.command) !== undefined)) {
		return 'command';
	}
	return undefined;
}

function readPath(input: Record<string, unknown>): string | undefined {
	for (const key of ['filePath', 'path']) {
		if (typeof input[key] === 'string') {
			return norm(input[key] as string);
		}
	}
	return undefined;
}

/** Every file a read call names, for the single-file and the `files` list shape. */
function readPaths(input: Record<string, unknown>): string[] {
	const entries = Array.isArray(input.files) ? input.files.filter(entry => entry && typeof entry === 'object') as Array<Record<string, unknown>> : [];
	return [input, ...entries].map(readPath).filter((file): file is string => file !== undefined);
}

function norm(file: string): string {
	return path.normalize(file);
}

const NON_CODE_NAMES = new Set(['.gitkeep', '.gitignore', '.gitattributes', '.keep', '.npmignore', '.dockerignore', '.editorconfig', 'license', 'licence', 'codeowners']);
const NON_CODE_EXTENSIONS = new Set(['.csv', '.tsv', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.lock']);

/** Docs and files no build or test reads. Editing them does not call for a check. */
function isDocPath(file: string): boolean {
	const ext = path.extname(file).toLowerCase();
	return DOC_EXTENSIONS.has(ext) || NON_CODE_EXTENSIONS.has(ext) || NON_CODE_NAMES.has(path.basename(file).toLowerCase());
}

interface LastCheck {
	passed: boolean;
	kind: CheckKind;
}

/** Workspace-relative design/spec image used by the UI visual check (5.9.F2). */
export const DEFAULT_DESIGN_SPEC_PATH = 'design-spec.png';

/** Extensions that count as UI for the design-spec check. Docs and binary assets are excluded. */
export const UI_PATH_RE = /\.(tsx|jsx|svelte|vue|css|scss|sass|less|html)$/i;

export function isUiPath(file: string): boolean {
	return UI_PATH_RE.test(file);
}

/** Defs/refs for one symbol, usually from the code index. */
export interface SymbolLocations {
	definitionFiles: readonly string[];
	/** Files that reference the symbol, excluding the definition files. */
	callerFiles: readonly string[];
}

/** Switches and wording for the read-before-edit ledger. Everything defaults to on. */
export interface VerificationOptions {
	/** Block an edit to a file that was not read since it last changed, once per version of the file. Default true. */
	readBeforeEdit?: boolean;
	/** Reads of the whole chat session. Without it only the reads of this turn count. */
	reads?: FileReadLedger;
	/** Folder that relative paths are resolved against, so both spellings of a path match. */
	root?: string;
	/** Block a signature change to an exported symbol whose usages were never looked up, once per symbol. Default true. */
	referencesBeforeChange?: boolean;
	/** After a rename, refuse the finish once while the old name is still used in the workspace. Default true. */
	staleRenames?: boolean;
	/** Make this tracker's edits visible to the editor's task_complete gate, which cannot see the loop's edit calls. */
	publishRenames?: boolean;
	/** Tool the message names for reading a file. */
	readTool?: string;
	/** Tool the message names for finding usages. */
	lookupTool?: string;
	/**
	 * Optional defs/refs lookup (from the code index). When it returns locations for a symbol, the edit is
	 * blocked until the definition file and at least one caller have been covered by a read or a search.
	 * Without it, the older rule still applies: the symbol name must appear in a search this turn.
	 */
	symbolLocations?: (symbol: string) => SymbolLocations | undefined;
	/**
	 * Design/spec image path for the UI visual check. Default is the workspace design image outside the project.
	 * Pass `false` to disable even when the file exists.
	 */
	designSpecPath?: string | false;
	/** Requirement bullets compared against a screenshot of the UI. */
	requirementBullets?: string[];
	/** Workspace-relative HTML (or similar) to open for the screenshot. Inferred from written UI files when omitted. */
	designSpecPage?: string;
}

interface Declaration {
	name: string;
	/** The declaration line with whitespace collapsed and the body cut off. Two equal strings mean an unchanged signature. */
	signature: string;
}

const TS_DECLARATION = /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)(.*)$/;
const PY_DECLARATION = /^(?:async\s+)?(def|class)\s+([A-Za-z]\w*)\s*(.*)$/;
const GO_DECLARATION = /^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)\s*(\(.*)$/;
const RUST_DECLARATION = /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait)\s+(\w+)(.*)$/;
const JAVA_DECLARATION = /^\s*public\s+(?:static\s+)?(?:final\s+)?(?:abstract\s+)?(?:synchronized\s+)?(?:[\w<>\[\],.?]+\s+)+?(\w+)\s*(\([^)]*\).*)$/;

function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** Exported declarations found line by line in a snippet of code. Public for tests. */
export function exportedDeclarations(code: string): Declaration[] {
	const found: Declaration[] = [];
	for (const line of code.split('\n')) {
		let match = TS_DECLARATION.exec(line);
		if (match) {
			const [, kind, name, rest] = match;
			// A constant's value is not its signature. Keep only a type annotation.
			const tail = kind === 'const' || kind === 'let' || kind === 'var' ? collapse(rest!.split('=')[0]!) : collapse(rest!.replace(/\s*\{.*$/, ''));
			found.push({ name: name!, signature: `${kind} ${name}${tail}` });
			continue;
		}
		match = PY_DECLARATION.exec(line);
		if (match && !match[2]!.startsWith('_')) {
			found.push({ name: match[2]!, signature: collapse(`${match[1]} ${match[2]} ${match[3]!.replace(/:\s*$/, '')}`) });
			continue;
		}
		match = GO_DECLARATION.exec(line);
		if (match) {
			found.push({ name: match[1]!, signature: collapse(`func ${match[1]}${match[2]!.replace(/\s*\{.*$/, '')}`) });
			continue;
		}
		match = RUST_DECLARATION.exec(line);
		if (match) {
			found.push({ name: match[2]!, signature: collapse(`${match[1]} ${match[2]}${match[3]!.replace(/\s*\{.*$/, '')}`) });
			continue;
		}
		match = JAVA_DECLARATION.exec(line);
		if (match && !/\b(?:if|for|while|switch|return|new)\b/.test(line)) {
			found.push({ name: match[1]!, signature: collapse(line.replace(/\s*\{.*$/, '')) });
		}
	}
	return found;
}

/**
 * Names of exported symbols that `before` declares and `after` no longer declares with the same signature.
 * A rename shows up as the old name. Public for tests.
 */
export function changedExportedSymbols(before: string, after: string): string[] {
	const kept = new Set(exportedDeclarations(after).map(item => item.signature));
	const names = new Set<string>();
	for (const item of exportedDeclarations(before)) {
		if (!kept.has(item.signature)) {
			names.add(item.name);
		}
	}
	return [...names];
}

function stringValues(value: unknown, depth: number, out: string[]): void {
	if (depth > 4 || value === null || value === undefined) {
		return;
	}
	if (typeof value === 'string') {
		out.push(value);
	} else if (Array.isArray(value)) {
		for (const item of value) {
			stringValues(item, depth + 1, out);
		}
	} else if (typeof value === 'object') {
		for (const item of Object.values(value as Record<string, unknown>)) {
			stringValues(item, depth + 1, out);
		}
	}
}

/** The text an edit removes and the text it puts in its place, across every edit tool shape we know. */
function editedText(name: string, input: Record<string, unknown>): { before: string; after: string } | undefined {
	const pairs: Array<{ before: string; after: string }> = [];
	const pick = (record: Record<string, unknown>) => {
		const before = record.oldString ?? record.old_string ?? record.old;
		const after = record.newString ?? record.new_string ?? record.new;
		if (typeof before === 'string' && typeof after === 'string') {
			pairs.push({ before, after });
		}
	};
	if (name === 'apply_patch') {
		const body = typeof input.input === 'string' ? input.input : '';
		const lines = body.split('\n');
		const removed = lines.filter(line => line.startsWith('-') && !line.startsWith('---')).map(line => line.slice(1));
		const added = lines.filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1));
		return removed.length > 0 ? { before: removed.join('\n'), after: added.join('\n') } : undefined;
	}
	pick(input);
	for (const key of ['replacements', 'edits']) {
		const list = input[key];
		if (Array.isArray(list)) {
			for (const item of list) {
				if (item && typeof item === 'object') {
					pick(item as Record<string, unknown>);
				}
			}
		}
	}
	if (pairs.length === 0) {
		return undefined;
	}
	return { before: pairs.map(pair => pair.before).join('\n'), after: pairs.map(pair => pair.after).join('\n') };
}

function lineCount(text: unknown): number {
	return typeof text === 'string' && text.length > 0 ? text.split('\n').length : 0;
}

/** Lines an edit adds plus removes, read from its input. Content that is not in the input counts as zero. */
function editedLines(name: string, input: Record<string, unknown>): number {
	const text = editedText(name, input);
	if (text) {
		const before = lineCount(text.before);
		const after = lineCount(text.after);
		// A patch lists removed and added lines separately. A replace swaps one block for another.
		return name === 'apply_patch' ? before + after : Math.max(before, after);
	}
	return lineCount(input.content) + lineCount(input.code) + lineCount(input.fileText);
}

/** True when two paths name the same file, allowing one to be relative to the workspace and the other absolute. */
function samePath(a: string, b: string): boolean {
	return a === b || a.endsWith(path.sep + b) || b.endsWith(path.sep + a);
}

/** Content state per file, keyed by the paths `trackedFiles` returns. Undefined when the file could not be read. */
export type FileStates = ReadonlyMap<string, string | undefined>;

/** The state of a text. Two equal states mean equal content, whatever the modified time says. */
export function contentState(text: string): string {
	return createHash('sha1').update(text).digest('base64');
}

/** Looks up the state of each file. A missing file or a failed read gives undefined and never throws. */
export async function readFileStates(files: readonly string[], stateOf: (file: string) => Promise<string | undefined>): Promise<Map<string, string | undefined>> {
	return new Map(await Promise.all(files.map(async file => {
		try {
			return [file, await stateOf(file)] as const;
		} catch {
			return [file, undefined] as const;
		}
	})));
}

/** True for a tool that shows the model a file's content. */
export function isReadTool(rawName: string): boolean {
	return READ_TOOLS.has(canonicalToolName(rawName));
}

interface ReadRecord {
	file: string;
	/** The tool call whose result holds the content. It tells whether the model still has it after a compaction. */
	callId?: string;
	/** Content state when the file was read, or after the agent's own last edit. */
	state?: string;
	/** The turn that wrote the record. An unknown state is only trusted within that turn. */
	turn: symbol;
}

/** What one chat session has read. Outlives the per-turn tracker. The oldest records are dropped first. */
export class FileReadLedger {
	static readonly MAX_RECORDS = 500;
	private records: ReadRecord[] = [];

	get size(): number {
		return this.records.length;
	}

	add(record: ReadRecord): void {
		this.records = this.records.filter(item => item.file !== record.file || item.callId !== record.callId);
		this.records.push(record);
		if (this.records.length > FileReadLedger.MAX_RECORDS) {
			this.records.shift();
		}
	}

	of(file: string): ReadRecord[] {
		return this.records.filter(item => samePath(item.file, file));
	}

	/** Drops the matching records and returns them. */
	remove(matches: (record: ReadRecord) => boolean): ReadRecord[] {
		const removed = this.records.filter(matches);
		this.records = this.records.filter(record => !removed.includes(record));
		return removed;
	}
}

const MAX_SESSION_LEDGERS = 32;
const sessionLedgers = new Map<string, FileReadLedger>();

/** The read ledger of one chat session. Only the most recently used sessions are kept. */
export function sessionReadLedger(sessionKey: string): FileReadLedger {
	const ledger = sessionLedgers.get(sessionKey) ?? new FileReadLedger();
	sessionLedgers.delete(sessionKey);
	sessionLedgers.set(sessionKey, ledger);
	if (sessionLedgers.size > MAX_SESSION_LEDGERS) {
		sessionLedgers.delete(sessionLedgers.keys().next().value as string);
	}
	return ledger;
}

/** What the host knows about a finished call: its id, and the state of each file it touched. */
export interface ToolSight {
	callId?: string;
	states?: FileStates;
}

export class VerificationTracker {
	private readonly reads: FileReadLedger;
	private readonly root: string | undefined;
	private readonly turn = Symbol('turn');
	/** Tool results the model still has. Undefined until the host reports the history. */
	private visibleCalls: Set<string> | undefined;
	/** Files the read gate blocked, with the content state it blocked at. A new state blocks again. */
	private readonly readGateShown = new Map<string, string | undefined>();
	/** Files whose gate a compaction opened again. Once per file, so repeated compactions cannot loop. */
	private readonly readGateRearmed = new Set<string>();
	private readonly symbolGateShown = new Set<string>();
	/** Identifiers the model has searched for or listed usages of. */
	private readonly lookedUp = new Set<string>();
	/** Paths covered by a read or a search this turn (for the defs/refs gate). */
	private readonly coveredPaths = new Set<string>();
	/** Files created in this turn. A new file has nothing to read and no callers yet. */
	private readonly created = new Set<string>();
	/** Non-doc files edited in this turn. Not cleared by a passing check. */
	private readonly changed = new Set<string>();
	private changedLineCount = 0;
	private readonly options: Required<Pick<VerificationOptions, 'readBeforeEdit' | 'referencesBeforeChange' | 'staleRenames' | 'publishRenames' | 'readTool' | 'lookupTool'>> & Pick<VerificationOptions, 'symbolLocations'>;
	/** Edits of this turn, kept so renamed identifiers can be found when the model is about to finish. */
	readonly renames = new RenameLedger();
	/** Files edited after the last check. Cleared by a passing check. */
	private pending = new Set<string>();
	private editedAfterLastCheck = false;
	private lastCheck: LastCheck | undefined;
	private consecutiveCheckFailures = 0;
	private lookedSinceFailure = true;
	private replanArmed = false;
	private nudges = 0;
	private failureNoted = false;
	/** Files made in this turn, with the lines written to each. */
	private readonly scratch = new Map<string, number>();
	/** Code edits so far, and the last build-class check (build, type check, diagnostics) and last test check. */
	private editSeq = 0;
	private lastBuild: BuildCheck | undefined;
	private lastTest: BuildCheck | undefined;
	/** UI files written this turn (for the design-spec visual check). */
	private readonly uiWritten = new Set<string>();
	private designSpecNudges = 0;
	readonly designSpecPath: string | false;
	readonly requirementBullets: string[];
	readonly designSpecPage: string | undefined;
	/** Images from the last design-spec check, for the finish nudge / refused finish. Cleared when taken. */
	private pendingDesignImages: MessageImage[] | undefined;

	/** At most this many "check your work" nudges per turn, so a stubborn model cannot loop forever. */
	static readonly MAX_NUDGES = 2;

	constructor(options: VerificationOptions = {}) {
		this.options = {
			readBeforeEdit: options.readBeforeEdit !== false,
			referencesBeforeChange: options.referencesBeforeChange !== false,
			staleRenames: options.staleRenames !== false,
			publishRenames: options.publishRenames === true,
			readTool: options.readTool ?? 'read_file',
			lookupTool: options.lookupTool ?? 'vscode_listCodeUsages or grep_search',
			symbolLocations: options.symbolLocations,
		};
		this.reads = options.reads ?? new FileReadLedger();
		this.root = options.root;
		this.designSpecPath = options.designSpecPath === false ? false : (options.designSpecPath ?? DEFAULT_DESIGN_SPEC_PATH);
		this.requirementBullets = options.requirementBullets ?? [];
		this.designSpecPage = options.designSpecPage;
		if (this.options.staleRenames && this.options.publishRenames) {
			publishRenameLedger(this.renames);
		}
	}

	/** UI files edited or created this turn. Empty for non-UI work. */
	get uiFiles(): string[] {
		return [...this.uiWritten];
	}

	/** True when UI files were written and the design-spec finish note has not run yet. */
	needsDesignSpecCheck(): boolean {
		return this.designSpecPath !== false && this.uiWritten.size > 0 && this.designSpecNudges < 1;
	}

	/** Record that the design-spec finish note was shown (at most once). */
	markDesignSpecNudge(): void {
		this.designSpecNudges++;
	}

	/** Stash screenshots/design images for the next finish message. */
	setDesignSpecImages(images: MessageImage[] | undefined): void {
		this.pendingDesignImages = images && images.length > 0 ? images : undefined;
	}

	/** Consume stashed design-spec images (once). */
	takeDesignSpecImages(): MessageImage[] | undefined {
		const images = this.pendingDesignImages;
		this.pendingDesignImages = undefined;
		return images;
	}

	/** Whether the finish gate should look for uses of a renamed name that remain. */
	get staleRenamesEnabled(): boolean {
		return this.options.staleRenames;
	}

	/** A note for the edit that was just applied when it renamed a declaration, once per rename. */
	takeRenameHint(): string | undefined {
		if (!this.options.staleRenames) {
			return undefined;
		}
		const fresh = this.renames.takeNewRenames();
		return fresh.length > 0 ? renameHint(fresh) : undefined;
	}

	/** Files whose content state the host should look up for this call. Empty for calls that neither read nor edit. */
	trackedFiles(rawName: string, rawInput: unknown): string[] {
		const name = canonicalToolName(rawName);
		const input = toolInput(rawInput);
		if (READ_TOOLS.has(name)) {
			return readPaths(input);
		}
		return EDIT_TOOLS.has(name) ? this.editTargets(name, rawInput, input).all : [];
	}

	/**
	 * The host reports which tool results the model still has, before each model request. After a compaction it also
	 * passes the ids from before it: reads that were summarized away count as unread again.
	 */
	noteHistory(visible: Iterable<string>, beforeCompaction?: Iterable<string>): void {
		const now = new Set(visible);
		if (beforeCompaction) {
			const gone = new Set([...beforeCompaction].filter(id => !now.has(id)));
			const lost = this.reads.remove(record => record.callId === undefined ? record.turn === this.turn : gone.has(record.callId));
			for (const { file } of lost) {
				if (this.readGateShown.has(file) && !this.readGateRearmed.has(file)) {
					this.readGateRearmed.add(file);
					this.readGateShown.delete(file);
				}
			}
			this.seenOutputs = this.seenOutputs.filter(output => output.callId !== undefined);
		}
		this.visibleCalls = now;
	}

	/** Per-range answers for the next edit, keyed by the paths `trackedFiles` returns. */
	noteRanges(covered: ReadonlyMap<string, boolean>): void {
		this.ranges = new Map([...covered].map(([file, value]) => [this.resolve(file), value]));
	}

	private ranges = new Map<string, boolean>();

	/** A message when this call should not run yet, otherwise undefined. `states` is the content on disk right now. */
	beforeTool(rawName: string, rawInput: unknown, states?: FileStates): string | undefined {
		const ranges = this.ranges;
		this.ranges = new Map();
		const name = canonicalToolName(rawName);
		if (!EDIT_TOOLS.has(name)) {
			return undefined;
		}
		const input = toolInput(rawInput);
		const targets = this.editTargets(name, rawInput, input);

		if (this.replanArmed && this.consecutiveCheckFailures >= 2 && !this.lookedSinceFailure) {
			this.replanArmed = false;
			return `Blocked: the last ${this.consecutiveCheckFailures} checks failed and you are about to edit again without looking. First read the file you are changing and the failing output. Say in one sentence what was wrong with the last attempt, then choose a different approach and edit.`;
		}

		for (const target of targets.existing) {
			const key = this.resolve(target);
			const state = states?.get(target);
			const range = ranges.get(key);
			if (range === true) {
				continue;
			}
			if (range === false && this.options.readBeforeEdit && !(this.readGateShown.has(key) && this.readGateShown.get(key) === state)) {
				this.readGateShown.set(key, state);
				return `Blocked once: the lines this edit changes in ${target} were not shown to you. Call ${this.options.readTool} on that part of the file, then repeat the edit.`;
			}
			if (this.knows(key, state) || (this.readGateShown.has(key) && this.readGateShown.get(key) === state)) {
				continue;
			}
			if (FUZZY_EDIT_TOOLS.has(name)) {
				this.readGateShown.set(key, state);
				return `Blocked: ${target} has not been read since it last changed, and ${name} does not fail when your idea of the file is wrong. Read it first, then repeat the edit.`;
			}
			if (this.options.readBeforeEdit && !isNewFileEdit(name, input) && !this.sawEditedText(input)) {
				this.readGateShown.set(key, state);
				return `Blocked once: ${target} has not been read since it last changed. Call ${this.options.readTool} on it, then repeat the edit.`;
			}
		}

		if (this.options.referencesBeforeChange) {
			const text = editedText(name, input);
			if (text) {
				const symbols = changedExportedSymbols(text.before, text.after);
				if (symbols.length > 0 && !targets.existing.every(target => this.isCreated(target))) {
					const message = this.referencesGateMessage(symbols);
					if (message) {
						return message;
					}
				}
			}
		}
		return undefined;
	}

	/**
	 * One block per symbol until its usages are covered. Prefer the code-index locations when available:
	 * the definition file and at least one caller must have been read or searched. Otherwise fall back to
	 * "the symbol name appeared in a search this turn".
	 */
	private referencesGateMessage(symbols: readonly string[]): string | undefined {
		const pending = symbols.filter(symbol => !this.symbolGateShown.has(symbol));
		if (pending.length === 0) {
			return undefined;
		}
		const locate = this.options.symbolLocations;
		for (const symbol of pending) {
			const locations = locate?.(symbol);
			if (locations && (locations.definitionFiles.length > 0 || locations.callerFiles.length > 0)) {
				const defCovered = locations.definitionFiles.length === 0
					|| locations.definitionFiles.some(file => this.pathCovered(file));
				const callerCovered = locations.callerFiles.length === 0
					|| locations.callerFiles.some(file => this.pathCovered(file));
				if (defCovered && callerCovered) {
					continue;
				}
				this.symbolGateShown.add(symbol);
				const defHint = locations.definitionFiles[0] ?? '(definition)';
				const callerHint = locations.callerFiles[0] ?? '(a caller)';
				const missing = [
					...(!defCovered ? [`read \`${defHint}\``] : []),
					...(!callerCovered ? [`read or search \`${callerHint}\` (and any other callers)`] : []),
				];
				return `Blocked once: this edit renames or changes the signature of exported \`${symbol}\`. Before changing it, ${missing.join(' and ')}. Then update every caller and repeat the edit.`;
			}
			if (this.lookedUp.has(symbol)) {
				continue;
			}
			this.symbolGateShown.add(symbol);
			const remaining = symbols.filter(name => !this.lookedUp.has(name));
			return `Blocked once: this edit renames or changes the signature of exported \`${remaining.join('`, `')}\`, and you have not looked up where it is used. Call ${this.options.lookupTool} for \`${symbol}\`, update every caller that needs it, then repeat this edit.`;
		}
		return undefined;
	}

	private pathCovered(file: string): boolean {
		for (const known of this.coveredPaths) {
			if (samePath(known, file)) {
				return true;
			}
		}
		return false;
	}

	/** Search results this turn. A search hit that shows the exact line being replaced counts as having seen it. */
	private seenOutputs: Array<{ text: string; callId?: string }> = [];

	private sawEditedText(input: Record<string, unknown>): boolean {
		const oldText = (record: Record<string, unknown>) => [record.old, record.old_string, record.oldString, record.oldText].find(value => typeof value === 'string') as string | undefined;
		const listed = ['replacements', 'edits'].flatMap(key => Array.isArray(input[key]) ? input[key] as unknown[] : []);
		const olds = listed.map(item => item && typeof item === 'object' ? oldText(item as Record<string, unknown>) : undefined);
		const single = oldText(input);
		if (single !== undefined || olds.length === 0) {
			olds.push(single);
		}
		// Every replaced text has to be in view. One that is not could be a guess.
		return olds.every(old => {
			const needle = old?.trim();
			return !!needle && needle.length >= 6 && !needle.includes('\n')
				&& this.seenOutputs.some(output => this.isVisible(output.callId) && output.text.includes(needle));
		});
	}

	private resolve(file: string): string {
		return this.root ? path.resolve(this.root, file) : file;
	}

	private isVisible(callId: string | undefined): boolean {
		return callId === undefined || this.visibleCalls === undefined || this.visibleCalls.has(callId);
	}

	/** True when the model still has the read. Without a call id or a reported history that is only sure in the same turn. */
	private holds(record: ReadRecord): boolean {
		return record.callId === undefined || this.visibleCalls === undefined ? record.turn === this.turn : this.visibleCalls.has(record.callId);
	}

	/** True when the model has read the file, or edited it itself, and the content is still the same. */
	private knows(file: string, state: string | undefined): boolean {
		return this.reads.of(file).some(record => this.holds(record) && record.state === state && (state !== undefined || record.turn === this.turn));
	}

	private noteRead(file: string, sight: ToolSight | undefined): void {
		this.reads.add({ file: this.resolve(file), callId: sight?.callId, state: sight?.states?.get(file), turn: this.turn });
	}

	/** The agent changed these files itself, so what it knew about them still holds for the new content. */
	private noteOwnEdit(rawName: string, rawInput: unknown, sight?: ToolSight): void {
		const name = canonicalToolName(rawName);
		for (const target of this.editTargets(name, rawInput, toolInput(rawInput)).all) {
			const file = this.resolve(target);
			const state = sight?.states?.get(target);
			// The read stays the source of the content: when a compaction drops it, the edit alone is not enough.
			const held = name === 'create_file' ? [] : this.reads.of(file).filter(record => this.holds(record));
			for (const record of held) {
				record.state = state;
				record.turn = this.turn;
			}
			if (held.length === 0) {
				this.noteRead(target, sight);
			}
			if (this.readGateShown.has(file)) {
				this.readGateShown.set(file, state);
			}
		}
	}

	/** A file this turn made and removed again, such as a script for one check, is not a change to review or to check. */
	private forgetScratch(target: string): boolean {
		const known = [...this.scratch.keys()].find(file => samePath(file, target));
		if (known === undefined) {
			return false;
		}
		this.changedLineCount -= this.scratch.get(known)!;
		for (const files of [this.scratch, this.created, this.pending, this.changed, this.uiWritten]) {
			files.delete(known);
		}
		return true;
	}

	private isCreated(target: string): boolean {
		return [...this.created].some(known => samePath(known, target));
	}

	/** Call after the tool ran. `failed` is the loop's own verdict (thrown error or failure text). */
	afterTool(rawName: string, rawInput: unknown, text: string, failed: boolean, sight?: ToolSight): void {
		const name = canonicalToolName(rawName);
		const input = toolInput(rawInput);
		if (sight?.callId !== undefined) {
			this.visibleCalls?.add(sight.callId);
		}

		if (READ_TOOLS.has(name)) {
			for (const file of failed ? [] : readPaths(input)) {
				this.noteRead(file, sight);
				this.coveredPaths.add(file);
			}
			this.lookedSinceFailure = true;
			return;
		}
		if (EXPLORE_TOOLS.has(name)) {
			this.lookedSinceFailure = true;
			if (!failed) {
				this.noteLookup(input);
				this.noteCoveredPaths(text);
				if (this.seenOutputs.length < 20) {
					this.seenOutputs.push({ text: text.slice(0, 20000), callId: sight?.callId });
				}
			}
			return;
		}

		if (EDIT_TOOLS.has(name)) {
			if (failed) {
				return;
			}
			const targets = this.editTargets(name, rawInput, input);
			if (name === 'delete_file' && targets.all.length > 0 && targets.all.every(target => this.forgetScratch(target))) {
				return;
			}
			const lines = editedLines(name, input);
			this.changedLineCount += lines;
			for (const target of targets.all) {
				if (this.scratch.has(target) || isNewFileEdit(name, input) || (!targets.existing.includes(target) && name !== 'delete_file')) {
					this.scratch.set(target, (this.scratch.get(target) ?? 0) + lines);
				}
			}
			if (this.options.staleRenames) {
				this.renames.record(name, input, targets.all);
			}
			this.noteOwnEdit(rawName, rawInput, sight);
			for (const target of targets.all) {
				if (!targets.existing.includes(target)) {
					this.created.add(target);
				}
				if (!isDocPath(target)) {
					this.pending.add(target);
					this.changed.add(target);
				}
				if (isUiPath(target)) {
					this.uiWritten.add(target);
				}
			}
			if (targets.all.some(target => !isDocPath(target))) {
				this.editSeq++;
			}
			this.editedAfterLastCheck = true;
			return;
		}

		if (TERMINAL_TOOLS.has(name) && !failed && typeof input.command === 'string' && SEARCH_COMMAND.test(input.command)) {
			this.noteLookup(input);
			this.noteCoveredPaths(text);
		}
		const kind = checkKind(name, input);
		if (TERMINAL_TOOLS.has(name) && !failed && typeof input.command === 'string') {
			removedPaths(input.command).forEach(file => this.forgetScratch(file));
		}
		if (!kind) {
			return;
		}
		// run_tests that found nothing to run is not a failing check. Nothing was checked either way, so the
		// edit stays unchecked and the stop nudge asks for a real check, or an honest "none could run".
		if (name === 'run_tests' && failed && /^No tests were run/.test(text)) {
			return;
		}
		// The same for a command that the user or a rule refused. A long text is the output of a check that did run.
		if (failed && text.length < 300 && NOT_RUN_TEXT.test(text) && !/\bexit\b/i.test(text)) {
			return;
		}
		const passed = !failed && checkPassed(kind, text);
		this.lastCheck = { passed, kind };
		this.editedAfterLastCheck = false;
		this.noteBuildCheck(name, input, passed, failed ? text : '');
		if (passed) {
			this.pending = new Set();
			this.consecutiveCheckFailures = 0;
			this.replanArmed = false;
		} else {
			this.consecutiveCheckFailures++;
			this.lookedSinceFailure = false;
			this.replanArmed = true;
		}
	}

	/** Remember a build, type check, diagnostics or test result so `lastBuildStatus` can report it at finish. */
	private noteBuildCheck(name: string, input: Record<string, unknown>, passed: boolean, failureText: string): void {
		// A command the user declined or a hook blocked never ran, so it says nothing about whether the code builds.
		if (!passed && NOT_RUN_TEXT.test(failureText)) {
			return;
		}
		let kind: BuildKind | undefined;
		let command: string | undefined;
		if (DIAGNOSTIC_TOOLS.has(name)) {
			kind = 'diagnostics';
		} else if (TEST_TOOLS.has(name)) {
			kind = 'test';
		} else if (typeof input.command === 'string') {
			kind = classifyBuildCommand(input.command);
			command = input.command.slice(0, 200);
		}
		if (!kind) {
			return;
		}
		const check: BuildCheck = { ok: passed, kind, command, at: Date.now(), editSeq: this.editSeq };
		if (kind === 'test') {
			this.lastTest = check;
		} else {
			this.lastBuild = check;
		}
	}

	/**
	 * Whether the last build or type check (or `get_errors`) passed. A later check replaces an earlier one, and a code edit
	 * after the last check makes the result stale (`ok` undefined). Test runs count only when no build-class check ran.
	 */
	lastBuildStatus(): BuildStatus {
		const last = this.lastBuild ?? this.lastTest;
		if (!last || !buildTrackingEnabled()) {
			return { ok: undefined, kind: undefined, stale: false };
		}
		const stale = this.editSeq > last.editSeq;
		return { ok: stale ? undefined : last.ok, kind: last.kind, command: last.command, at: last.at, stale };
	}

	/** What to tell the model to run. The runtime sets it from the tools that exist, so the nudge never names a missing tool. */
	checkHint = 'get_errors on those files, or the test or build command';

	/** False when the workspace has no manifest, so there is nothing to run and the nudge would only send the model searching. */
	projectHasChecks = true;

	/** The project's test command when the request was a fix, so another check (types, editor errors) does not replace the tests. */
	requiredTests: string | undefined;
	private testsAsked = false;


	/**
	 * Text to send as the next user message when the model is about to stop, or undefined.
	 * `canCheck` is false when no tool exists that could check the change.
	 */
	stopNudge(canCheck: boolean): string | undefined {
		const maxNudges = verifyMaxNudges();
		const hardBuild = requirePassingBuildCheck();
		const build = this.lastBuildStatus();
		if (hardBuild && canCheck && this.projectHasChecks && this.changed.size > 0 && build.ok !== true) {
			const extra = hardBuild ? 6 : 0;
			if (this.nudges < maxNudges + extra) {
				this.nudges++;
				const reason = build.ok === false
					? 'The last build or type check failed.'
					: VERIFY_NUDGE_BUILD;
				return `${reason} Run ${this.checkHint}, fix every error, and run it again. Do not finish until it passes.`;
			}
		}
		if (!canCheck || this.nudges >= maxNudges) {
			return undefined;
		}
		const files = [...this.pending];
		if (files.length > 0 && (this.lastCheck === undefined || this.editedAfterLastCheck)) {
			if (!this.projectHasChecks) {
				return undefined;
			}
			this.nudges++;
			return `You changed ${list(files)} ${VERIFY_NUDGE_UNCHECKED} Run the check that covers it: ${this.checkHint}, and read the result. If it fails, fix it and run the same check again. Reply that it is done only after a check passes. Look for a check at most once (package.json scripts or an obvious test command). If there is none, or it cannot run here, do not keep searching: say that plainly in your final reply and finish.`;
		}
		if (this.lastCheck && !this.lastCheck.passed && files.length > 0) {
			this.nudges++;
			return `${VERIFY_NUDGE_FAILED} Read the failure, fix the cause, and run the same check again. Do not say it is fixed until it passes.`;
		}
		if (this.requiredTests && this.changed.size > 0 && !this.testsPassed && !this.testsAsked) {
			this.testsAsked = true;
			this.nudges++;
			return `You fixed ${list([...this.changed])} ${VERIFY_NUDGE_TESTS} Run ${this.requiredTests} and read the result. If a test fails, fix the cause and run it again. A script or values of your own do not replace the project's tests. If they cannot run here, say so plainly.`;
		}
		return undefined;
	}

	/** True when the project's tests passed and no code changed since. */
	get testsPassed(): boolean {
		return this.lastTest?.ok === true && this.lastTest.editSeq === this.editSeq;
	}

	/** True once per turn, right after the first check that failed on an edit. A failure before any edit is usually the reported problem itself. */
	takeFirstFailure(): boolean {
		if (this.failureNoted || this.editSeq === 0 || this.editedAfterLastCheck || this.consecutiveCheckFailures === 0 || this.lookedSinceFailure) {
			return false;
		}
		this.failureNoted = true;
		return true;
	}

	/** Read-only view of where the turn stands. Used by the harness to label failures. */
	get status(): { uncheckedEdits: boolean; lastCheckFailed: boolean; checkRan: boolean } {
		return {
			uncheckedEdits: this.pending.size > 0 && (this.lastCheck === undefined || this.editedAfterLastCheck),
			lastCheckFailed: this.lastCheck !== undefined && !this.lastCheck.passed && this.pending.size > 0,
			checkRan: this.lastCheck !== undefined,
		};
	}

	/** Rough count of lines added plus removed by the edits of this turn, from the edit inputs. */
	get changedLines(): number {
		return this.changedLineCount;
	}

	/** Code files (not docs) edited or created in this turn. A passing check does not clear it. */
	get changedFiles(): string[] {
		return [...this.changed];
	}

	/** Remember every identifier in a search so a later signature change knows its usages were looked up. */
	private noteLookup(input: Record<string, unknown>): void {
		const strings: string[] = [];
		stringValues(input, 0, strings);
		for (const text of strings) {
			for (const token of text.replace(/\\[bBwWsSdD]/g, ' ').match(/[A-Za-z_$][\w$]*/g) ?? []) {
				this.lookedUp.add(token);
			}
		}
	}

	/** Paths that appeared in a search result (`path:line:` style lines). */
	private noteCoveredPaths(text: string): void {
		for (const match of text.matchAll(/(?:^|\n)((?:[\w.@+/-]+\/)*[\w.@+/-]+\.[A-Za-z0-9]+)(?::\d+)?/g)) {
			const file = match[1];
			if (file && !file.startsWith('http')) {
				this.coveredPaths.add(file);
			}
		}
	}

	get nudgeCount(): number {
		return this.nudges;
	}

	private editTargets(name: string, rawInput: unknown, input: Record<string, unknown>): { all: string[]; existing: string[] } {
		let paths = writtenPaths(name, rawInput);
		if (paths.length === 0 && typeof input.path === 'string') {
			paths = [input.path];
		}
		const all = paths.map(norm);
		if (name === 'create_file') {
			return { all, existing: [] };
		}
		if (name === 'apply_patch') {
			const body = typeof input.input === 'string' ? input.input : '';
			const added = new Set([...body.matchAll(/^\*\*\* Add File:\s*(.+?)\s*$/gm)].map(match => norm(match[1]!)));
			return { all, existing: all.filter(file => !added.has(file)) };
		}
		return { all, existing: all };
	}
}

/** The files that the `rm` parts of a command name. */
function removedPaths(command: string): string[] {
	return command.split(/&&|\|\||[;|\n]/).map(part => part.trim().split(/\s+/)).filter(words => words[0] === 'rm')
		.flatMap(words => words.slice(1)).filter(word => !word.startsWith('-')).map(word => norm(word.replace(/^['"]|['"]$/g, '')));
}

/** A harness edit with an empty `old` creates the file, so there is nothing to read. */
function isNewFileEdit(name: string, input: Record<string, unknown>): boolean {
	return name === 'edit' && input.old === '' && typeof input.new === 'string';
}

function checkPassed(kind: CheckKind, text: string): boolean {
	if (kind === 'diagnostics') {
		return /no errors found/i.test(text) || text.trim().length === 0;
	}
	return !FAILURE_TEXT.test(text);
}

function list(files: readonly string[]): string {
	const names = files.slice(0, 5).map(file => path.basename(file));
	return files.length > 5 ? `${names.join(', ')} and ${files.length - 5} more` : names.join(', ');
}

export type DesignSpecCheckStatus = 'compared' | 'attached' | 'skipped';

export interface DesignSpecCheckResult {
	status: DesignSpecCheckStatus;
	note: string;
	images?: MessageImage[];
	findings?: string[];
}

/**
 * When UI files were written and a design/spec image exists, screenshot via `host.browser` and compare.
 * Calls remote `/agent-tools/compare-image` when a remote client exists; otherwise attaches images for the model;
 * otherwise skips with a clear note. Never fails non-UI tasks (no UI writes → skipped immediately).
 */
export async function runDesignSpecCheck(input: {
	host: TeenvaHost;
	remote?: RemoteClient;
	designSpecPath?: string | false;
	requirementBullets?: string[];
	uiFiles: readonly string[];
	pagePath?: string;
}): Promise<DesignSpecCheckResult> {
	if (input.designSpecPath === false) {
		return { status: 'skipped', note: 'design-spec check disabled.' };
	}
	if (input.uiFiles.length === 0) {
		return { status: 'skipped', note: 'design-spec check skipped: no UI files were written.' };
	}
	const rel = input.designSpecPath ?? DEFAULT_DESIGN_SPEC_PATH;
	const abs = path.isAbsolute(rel)
		? rel
		: rel === DEFAULT_DESIGN_SPEC_PATH
			? designSpecPath(input.host.workspaceRoot)
			: path.resolve(input.host.workspaceRoot, rel);
	const designBytes = await readHostBytes(input.host, abs);
	if (!designBytes) {
		return { status: 'skipped', note: `design-spec check skipped: no design image at ${rel}.` };
	}

	const page = input.pagePath ?? input.uiFiles.find(file => /\.html$/i.test(file));
	if (!input.host.browser) {
		return {
			status: 'skipped',
			note: 'design-spec check skipped: host.browser is not available (cannot screenshot).',
		};
	}
	if (!page) {
		return {
			status: 'skipped',
			note: 'design-spec check skipped: no HTML page to open for a screenshot (pass designSpecPage or write an .html file).',
		};
	}

	const pageUrl = pathToFileURL(path.isAbsolute(page) ? page : path.resolve(input.host.workspaceRoot, page)).href;
	const opened = await input.host.browser({ action: 'open', url: pageUrl });
	if (/^browser failed:/i.test(opened.output)) {
		return { status: 'skipped', note: `design-spec check skipped: ${opened.output}` };
	}
	const shot = await input.host.browser({ action: 'screenshot' });
	if (!shot.image || /^browser failed:/i.test(shot.output)) {
		return { status: 'skipped', note: `design-spec check skipped: screenshot failed (${shot.output}).` };
	}

	const designImage: MessageImage = {
		mediaType: 'image/png',
		base64: Buffer.from(designBytes).toString('base64'),
	};
	const bullets = input.requirementBullets ?? [];

	if (input.remote) {
		try {
			const response = await remoteJson(input.remote, '/agent-tools/compare-image', {
				design_image: designImage.base64,
				screenshot: shot.image.base64,
				requirements: bullets,
			});
			const parsed = remoteText(response);
			if (parsed.ok) {
				const findings = extractCompareFindings(parsed.text);
				return {
					status: 'compared',
					note: findings.length > 0
						? `Design-spec compare-image result:\n${findings.map(line => `- ${line}`).join('\n')}`
						: `Design-spec compare-image result:\n${parsed.text.slice(0, 2000)}`,
					findings,
					images: [designImage, shot.image],
				};
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				status: 'attached',
				note: `design-spec compare-image failed (${message}). Images attached for a visual check against: ${bullets.length > 0 ? bullets.join('; ') : '(no requirement bullets)'}.`,
				images: [designImage, shot.image],
			};
		}
		return {
			status: 'attached',
			note: 'design-spec compare-image was unavailable. Images attached for a visual check against the requirement bullets.',
			images: [designImage, shot.image],
		};
	}

	return {
		status: 'attached',
		note: `design-spec: remote compare-image not configured. Design image and screenshot attached for a visual check against: ${bullets.length > 0 ? bullets.join('; ') : '(no requirement bullets)'}.`,
		images: [designImage, shot.image],
	};
}

/**
 * Finish-gate helper: runs the design-spec check at most once when UI files were written.
 * Returns a user-message note, or undefined when nothing applies (non-UI / no spec / already checked).
 */
export async function designSpecFinishNote(input: {
	tracker: VerificationTracker;
	host: TeenvaHost;
	remote?: RemoteClient;
	requirementBullets?: string[];
}): Promise<string | undefined> {
	if (!input.tracker.needsDesignSpecCheck()) {
		return undefined;
	}
	input.tracker.markDesignSpecNudge();
	const result = await runDesignSpecCheck({
		host: input.host,
		remote: input.remote,
		designSpecPath: input.tracker.designSpecPath,
		requirementBullets: input.requirementBullets ?? input.tracker.requirementBullets,
		uiFiles: input.tracker.uiFiles,
		pagePath: input.tracker.designSpecPage,
	});
	if (result.status === 'skipped' && /no design image|no UI files|disabled/i.test(result.note)) {
		return undefined;
	}
	if (result.images && result.images.length > 0) {
		input.tracker.setDesignSpecImages(result.images);
	}
	return result.note;
}

async function readHostBytes(host: TeenvaHost, absPath: string): Promise<Uint8Array | undefined> {
	try {
		if (host.readBytes) {
			return await host.readBytes(absPath);
		}
		if (!(await host.fileExists(absPath))) {
			return undefined;
		}
		const text = await host.readFile(absPath);
		return new TextEncoder().encode(text);
	} catch {
		return undefined;
	}
}

function extractCompareFindings(text: string): string[] {
	try {
		const parsed = JSON.parse(text) as { findings?: unknown; bullets?: unknown; text?: unknown };
		const list = parsed.findings ?? parsed.bullets;
		if (Array.isArray(list)) {
			return list.map(item => typeof item === 'string' ? item : JSON.stringify(item)).filter(Boolean).slice(0, 20);
		}
		if (typeof parsed.text === 'string') {
			return parsed.text.split('\n').map(line => line.replace(/^[-*]\s*/, '').trim()).filter(Boolean).slice(0, 20);
		}
	} catch {
		// plain text
	}
	return text.split('\n').map(line => line.replace(/^[-*]\s*/, '').trim()).filter(Boolean).slice(0, 20);
}
