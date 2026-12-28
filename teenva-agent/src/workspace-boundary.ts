import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScriptStore } from './script-registry.ts';
import { judgeShellCommand, type JudgePolicy } from './shell-judge.ts';
import { ShellParseError } from './shell-parse.ts';

/**
 * Workspace boundary for writes. The editor's file tools take absolute paths, so a model that
 * guesses a home-directory path creates files and folders outside the open folder. These checks
 * run before the tool does. They are a static guard against mistakes, not a sandbox.
 *
 * Shell commands are parsed (`shell-parse.ts`) and judged by `shell-judge.ts`: variables, command
 * substitutions, `sh -c`, `eval`, `xargs`, `find -exec`, and a script the model wrote and then runs
 * (shell by parse, Python/Node/Ruby/Perl/PHP by `script-scan.ts`). What it cannot see is listed in
 * docs/teenva-agent/07-tools-safety-and-modes.md. A program that is itself the writer (`make`,
 * `npm run`, a compiled binary, a symlink inside the workspace) is not looked into.
 *
 * Only mutation is blocked. Reading outside the workspace stays allowed.
 */

const FILE_WRITE_TOOLS = new Set([
	'create_file', 'copilot_createFile',
	'create_directory', 'copilot_createDirectory',
	'replace_string_in_file', 'copilot_replaceString',
	'multi_replace_string_in_file', 'copilot_multiReplaceString',
	'insert_edit_into_file', 'copilot_insertEdit',
	'edit_notebook_file', 'copilot_editNotebook',
]);
const PATCH_TOOLS = new Set(['apply_patch', 'copilot_applyPatch']);
const TERMINAL_TOOLS = new Set(['run_in_terminal', 'copilot_runInTerminal', 'run_terminal']);

const PATH_KEYS = ['filePath', 'dirPath', 'path'];

/** Paths a write may reach even though they are outside every workspace folder. */
const DEFAULT_ALLOWED_OUTSIDE = ['/dev'];

export interface BoundaryOptions {
	/** Home directory used to expand `~` and `$HOME`. Defaults to the OS home. */
	home?: string;
	/** Extra absolute prefixes that writes may reach. */
	allowedOutside?: readonly string[];
	/** Scripts the model wrote in this session. Read when the model runs one, and filled from commands that write one. */
	scripts?: ScriptStore;
	/** Replaces reading a script from disk. By default a regular file under 200 KB inside a workspace folder is read. */
	readFile?: (absolute: string) => string | undefined;
	/** Directory that `$TMPDIR` and `mktemp` resolve to. Defaults to the OS temp directory. */
	tmpDir?: string;
	/** Name that `$USER` resolves to. */
	user?: string;
	/** Shell-AST pass for terminal commands. Default on. `TEENVA_SHELL_AST=0` (or `false`/`off`) turns it off. */
	shellAst?: boolean;
}

/** True unless the option or the `TEENVA_SHELL_AST` environment switch turns the shell-AST pass off. */
export function shellAstEnabled(options: BoundaryOptions = {}): boolean {
	if (options.shellAst !== undefined) {
		return options.shellAst;
	}
	return !/^(0|false|off|no)$/i.test((process.env.TEENVA_SHELL_AST ?? '').trim());
}

/** One line for the prompt. Tells the model where it may write and why paths must be absolute-correct. */
export function workspaceBoundaryNote(roots: readonly string[]): string {
	if (roots.length === 0) {
		return '';
	}
	const list = roots.map(root => `- ${root}`).join('\n');
	return `# Workspace boundary\n\nWorkspace folder${roots.length > 1 ? 's' : ''}:\n${list}\n\nCreate, edit, move, and delete files and folders only inside ${roots.length > 1 ? 'these folders' : 'this folder'}. File tools take absolute paths, so build each path from the folder above. Never guess a home-directory path. Do not cd out of the workspace. A write outside it is blocked.`;
}

export function isInsideRoots(roots: readonly string[], target: string): boolean {
	return roots.some(root => isInside(root, target));
}

function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	if (relative === '') {
		return true;
	}
	if (relative === '..' || relative.startsWith(`..${path.sep}`)) {
		return false;
	}
	return !path.isAbsolute(relative);
}

/**
 * A reason string when this tool call would write outside the workspace, otherwise undefined.
 * `toolName` may be the plain or the contributed (`copilot_…`) name.
 */
export function toolBoundaryReason(
	roots: readonly string[],
	toolName: string,
	input: unknown,
	options: BoundaryOptions = {},
): string | undefined {
	if (roots.length === 0) {
		return undefined;
	}
	if (FILE_WRITE_TOOLS.has(toolName)) {
		for (const candidate of writePaths(typeof input === 'string' ? asRecord(input) : input)) {
			const reason = checkPath(roots, candidate, roots[0]!, options, toolName);
			if (reason) {
				return reason;
			}
		}
		return undefined;
	}
	if (PATCH_TOOLS.has(toolName)) {
		for (const candidate of patchPaths(input)) {
			const reason = checkPath(roots, candidate, roots[0]!, options, toolName);
			if (reason) {
				return reason;
			}
		}
		return undefined;
	}
	if (TERMINAL_TOOLS.has(toolName)) {
		const record = asRecord(input);
		const command = typeof record.command === 'string' ? record.command : undefined;
		const cwd = typeof record.cwd === 'string' ? resolveCandidate(record.cwd, roots[0]!, options) : undefined;
		// A terminal that already sits outside the workspace is fine for reads. Writes are judged against its cwd.
		return command ? commandBoundaryReason(roots, command, options, cwd ?? roots[0]!) : undefined;
	}
	return undefined;
}

/**
 * A reason when a shell command would change the directory out of, or write outside, the workspace.
 * The command is parsed and judged statement by statement. A command that cannot be parsed falls back to
 * the older text heuristics, and is blocked when it mixes a write command with variables or substitutions.
 */
export function commandBoundaryReason(
	roots: readonly string[],
	command: string,
	options: BoundaryOptions = {},
	startCwd: string = roots[0] ?? '',
): string | undefined {
	if (roots.length === 0) {
		return undefined;
	}
	if (!shellAstEnabled(options)) {
		return legacyCommandReason(roots, command, options, startCwd);
	}
	let result;
	try {
		result = judgeShellCommand(command, buildPolicy(roots, options), startCwd);
	} catch (error) {
		if (error instanceof ShellParseError) {
			return fallbackReason(roots, command, options, startCwd);
		}
		throw error;
	}
	if (result.reason) {
		return result.reason;
	}
	if (options.scripts) {
		for (const [absolute, content] of result.written) {
			options.scripts.set(absolute, content);
		}
	}
	return undefined;
}

const MAX_SCRIPT_BYTES = 200_000;

function buildPolicy(roots: readonly string[], options: BoundaryOptions): JudgePolicy {
	return {
		roots,
		home: options.home ?? os.homedir(),
		tmp: options.tmpDir ?? os.tmpdir(),
		user: options.user ?? currentUser(),
		allows: absolute => isInsideRoots(roots, absolute) || allowedOutside(absolute, options),
		scriptTexts: absolute => {
			const texts: string[] = [];
			const remembered = options.scripts?.get(absolute);
			if (remembered !== undefined) {
				texts.push(remembered);
			}
			if (isInsideRoots(roots, absolute)) {
				const onDisk = (options.readFile ?? readScriptFromDisk)(absolute);
				if (onDisk !== undefined && !texts.includes(onDisk)) {
					texts.push(onDisk);
				}
			}
			return texts;
		},
		fallback: (text, cwd) => fallbackReason(roots, text, options, cwd),
	};
}

function currentUser(): string {
	try {
		return process.env.USER || os.userInfo().username;
	} catch {
		return 'user';
	}
}

/** Reads a script when it is a small text file. Packages and virtual environments are not scripts the model wrote. */
function readScriptFromDisk(absolute: string): string | undefined {
	if (/[\\/](?:node_modules|\.git|\.venv|venv|site-packages)[\\/]/.test(absolute)) {
		return undefined;
	}
	try {
		const info = statSync(absolute);
		if (!info.isFile() || info.size > MAX_SCRIPT_BYTES) {
			return undefined;
		}
		const text = readFileSync(absolute, 'utf8');
		return text.includes('\u0000') ? undefined : text;
	} catch {
		return undefined;
	}
}

const WRITE_WORD = /(?:^|[\s;&|(`'"])(?:rm|rmdir|mv|cp|mkdir|touch|dd|tee|chmod|chown|chgrp|ln|truncate|shred|install|rsync|unlink|sed\s+-[A-Za-z]*i|find\b[^\n]*-(?:delete|exec))(?=[\s;&|)`'"]|$)|(?:^|[^<>&0-9])>>?[ \t]*[^&\s]/;
const DYNAMIC_CONSTRUCT = /[$`]|<\(|>\(|\beval\b|\bxargs\b/;

/** When the parser gives up: the old text heuristics, plus a block when a write command meets a dynamic construct. */
function fallbackReason(roots: readonly string[], command: string, options: BoundaryOptions, startCwd: string): string | undefined {
	const legacy = legacyCommandReason(roots, command, options, startCwd);
	if (legacy) {
		return legacy;
	}
	if (WRITE_WORD.test(command) && DYNAMIC_CONSTRUCT.test(command)) {
		return `Blocked: this command could not be parsed, so its write targets cannot be checked, and it combines a write command with variables or substitutions. Rewrite it as simple commands with literal paths inside the workspace (${roots.join(', ')}).`;
	}
	return undefined;
}

/** The text-based check that ran before the shell parser existed. Kept for commands the parser rejects. */
function legacyCommandReason(
	roots: readonly string[],
	command: string,
	options: BoundaryOptions,
	startCwd: string,
): string | undefined {
	let cwd = startCwd;
	for (const segment of splitCommand(command)) {
		const result = segmentReason(roots, segment, cwd, options);
		if (result.reason) {
			return result.reason;
		}
		cwd = result.cwd;
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// File tools

/** Paths a file-writing tool names, for any of its input shapes. Empty for other tools. */
export function writtenPaths(toolName: string, input: unknown): string[] {
	if (FILE_WRITE_TOOLS.has(toolName)) {
		return writePaths(typeof input === 'string' ? asRecord(input) : input);
	}
	if (PATCH_TOOLS.has(toolName)) {
		return patchPaths(input);
	}
	return [];
}

/** Script-like files a tool call creates, with their text: `create_file` content and `*** Add File` bodies of a patch. */
export function scriptWritesFromTool(toolName: string, input: unknown, base: string, options: BoundaryOptions = {}): { path: string; content: string }[] {
	const found: { path: string; content: string }[] = [];
	const add = (target: string, content: string) => {
		const resolved = resolveCandidate(target, base, options);
		if (resolved && /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|rb|pl|php)$/i.test(resolved) || content.startsWith('#!')) {
			if (resolved) {
				found.push({ path: resolved, content });
			}
		}
	};
	if (toolName === 'create_file' || toolName === 'copilot_createFile') {
		const record = asRecord(input);
		if (typeof record.filePath === 'string' && typeof record.content === 'string') {
			add(record.filePath, record.content);
		}
	} else if (PATCH_TOOLS.has(toolName)) {
		const body = typeof asRecord(input).input === 'string' ? asRecord(input).input as string : '';
		let target: string | undefined;
		let lines: string[] = [];
		const flush = () => {
			if (target !== undefined) {
				add(target, lines.join('\n') + (lines.length ? '\n' : ''));
			}
			target = undefined;
			lines = [];
		};
		for (const line of body.split('\n')) {
			const header = /^\*\*\* (Add File|Update File|Delete File|Move to|End Patch|Begin Patch)(?::\s*(.+?))?\s*$/.exec(line);
			if (header) {
				flush();
				if (header[1] === 'Add File' && header[2]) {
					target = header[2];
				}
				continue;
			}
			if (target !== undefined && line.startsWith('+')) {
				lines.push(line.slice(1));
			}
		}
		flush();
	}
	return found;
}

/** Remembers the script text of a file-tool call, so a later run of that script can be judged. */
export function rememberScriptWrites(store: ScriptStore, toolName: string, input: unknown, base: string, options: BoundaryOptions = {}): void {
	for (const item of scriptWritesFromTool(toolName, input, base, options)) {
		store.set(item.path, item.content);
	}
}

function writePaths(input: unknown): string[] {
	const found: string[] = [];
	collectPaths(input, 0, found);
	return found;
}

function collectPaths(value: unknown, depth: number, found: string[]): void {
	if (depth > 4 || !value || typeof value !== 'object') {
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			collectPaths(item, depth + 1, found);
		}
		return;
	}
	const record = value as Record<string, unknown>;
	for (const key of PATH_KEYS) {
		if (typeof record[key] === 'string') {
			found.push(record[key] as string);
		}
	}
	if (Array.isArray(record.replacements)) {
		collectPaths(record.replacements, depth + 1, found);
	}
}

function patchPaths(input: unknown): string[] {
	const record = asRecord(input);
	const body = typeof record.input === 'string' ? record.input : '';
	const found: string[] = [];
	for (const match of body.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm)) {
		found.push(match[1]!);
	}
	return found;
}

function checkPath(
	roots: readonly string[],
	candidate: string,
	base: string,
	options: BoundaryOptions,
	toolName: string,
): string | undefined {
	const resolved = resolveCandidate(candidate, base, options);
	if (!resolved) {
		return undefined; // not a file path (untitled:, vscode-userdata:, …)
	}
	if (isInsideRoots(roots, resolved) || allowedOutside(resolved, options)) {
		return undefined;
	}
	return outsideMessage(toolName, candidate, roots);
}

function outsideMessage(toolName: string, candidate: string, roots: readonly string[]): string {
	return `Blocked: ${toolName} would write outside the workspace (${candidate}). Workspace folders: ${roots.join(', ')}. Use a path inside the workspace. If the user asked for a location outside it, tell them and ask them to open that folder or allow it: the setting teenva.agent.allowOutsideWorkspace in the editor, or --allow-dir <folder> in the CLI.`;
}

function resolveCandidate(raw: string, base: string, options: BoundaryOptions): string | undefined {
	const text = raw.trim();
	if (!text) {
		return undefined;
	}
	if (/^file:\/\//i.test(text)) {
		try {
			return path.resolve(fileURLToPath(text));
		} catch {
			return undefined;
		}
	}
	if (/^[a-z][a-z0-9+.-]+:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) {
		return undefined;
	}
	return path.resolve(base, expandHome(text, options));
}

function expandHome(text: string, options: BoundaryOptions): string {
	const home = options.home ?? os.homedir();
	if (text === '~') {
		return home;
	}
	if (text.startsWith('~/') || text.startsWith('~\\')) {
		return path.join(home, text.slice(2));
	}
	return text
		.replace(/^\$\{HOME\}/, home)
		.replace(/^\$HOME(?![A-Za-z0-9_])/, home);
}

function allowedOutside(resolved: string, options: BoundaryOptions): boolean {
	return [...DEFAULT_ALLOWED_OUTSIDE, ...(options.allowedOutside ?? [])].some(prefix => isInside(prefix, resolved));
}

// ---------------------------------------------------------------------------------------------
// Shell commands

interface SegmentResult {
	reason?: string;
	cwd: string;
}

/** Programs whose every non-flag argument is a path they change. */
const ALL_ARGS_MUTATE = new Set(['mkdir', 'touch', 'rm', 'rmdir', 'unlink', 'mv', 'truncate', 'tee', 'chmod', 'chown', 'shred']);
/** Programs that read their sources and write only the last argument. */
const LAST_ARG_MUTATES = new Set(['cp', 'rsync', 'install', 'ln']);
const WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PREFIXES = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec']);

function segmentReason(roots: readonly string[], segment: string, cwdIn: string, options: BoundaryOptions): SegmentResult {
	let cwd = cwdIn;
	let tokens = tokenize(segment);
	while (tokens.length > 0 && (PREFIXES.has(tokens[0]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]!))) {
		tokens = tokens.slice(1);
	}
	const redirect = redirectTargets(tokens);
	tokens = redirect.rest;
	for (const target of redirect.targets) {
		const reason = checkShellPath(roots, target, cwd, options, 'a redirect');
		if (reason) {
			return { reason, cwd };
		}
	}
	const program = tokens[0];
	if (!program) {
		return { cwd };
	}
	const args = tokens.slice(1);
	const positional = args.filter(arg => !arg.startsWith('-'));

	if (WRAPPERS.has(program)) {
		const flag = args.indexOf('-c');
		const script = flag >= 0 ? args[flag + 1] : undefined;
		if (script) {
			return { reason: legacyCommandReason(roots, script, options, cwd), cwd };
		}
		return { cwd };
	}

	if (program === 'cd' || program === 'pushd') {
		const target = args.find(arg => arg === '-' || !arg.startsWith('-'));
		if (target === undefined || target === '~') {
			return outsideCd(roots, options.home ?? os.homedir(), cwd, options);
		}
		if (target === '-') {
			return { reason: 'Blocked: cd - goes to a directory this check cannot track. Use a path inside the workspace.', cwd };
		}
		if (unresolvable(target)) {
			return { cwd };
		}
		return outsideCd(roots, path.resolve(cwd, expandHome(target, options)), cwd, options);
	}

	let mutated: string[] = [];
	if (ALL_ARGS_MUTATE.has(program)) {
		mutated = positional;
	} else if (LAST_ARG_MUTATES.has(program)) {
		const targetDirectory = optionValue(args, ['-t', '--target-directory']);
		if (targetDirectory) {
			mutated = [targetDirectory];
		} else if (positional.length >= 2) {
			mutated = [positional.at(-1)!];
		}
	} else if (program === 'dd') {
		mutated = args.filter(arg => arg.startsWith('of=')).map(arg => arg.slice(3));
	} else if (program === 'git') {
		mutated = gitTargets(args);
	} else if (program === 'unzip') {
		mutated = [optionValue(args, ['-d'])].filter((item): item is string => item !== undefined);
	} else if (program === 'tar') {
		mutated = [optionValue(args, ['-C', '--directory'])].filter((item): item is string => item !== undefined);
	} else if (program === 'curl') {
		mutated = [optionValue(args, ['-o', '--output', '--output-dir'])].filter((item): item is string => item !== undefined);
	} else if (program === 'wget') {
		mutated = [optionValue(args, ['-O', '-P', '--output-document', '--directory-prefix'])].filter((item): item is string => item !== undefined);
	}
	for (const target of mutated) {
		const reason = checkShellPath(roots, target, cwd, options, program);
		if (reason) {
			return { reason, cwd };
		}
	}
	return { cwd };
}

function outsideCd(roots: readonly string[], target: string, cwd: string, options: BoundaryOptions): SegmentResult {
	if (isInsideRoots(roots, target) || allowedOutside(target, options)) {
		return { cwd: target };
	}
	return {
		reason: `Blocked: cd ${target} leaves the workspace and the shell keeps that directory for later commands. Stay inside ${roots.join(', ')} and use paths relative to it.`,
		cwd,
	};
}

function checkShellPath(
	roots: readonly string[],
	raw: string,
	cwd: string,
	options: BoundaryOptions,
	what: string,
): string | undefined {
	if (unresolvable(raw)) {
		return undefined;
	}
	const resolved = path.resolve(cwd, expandHome(raw, options));
	if (isInsideRoots(roots, resolved) || allowedOutside(resolved, options)) {
		return undefined;
	}
	const shown = path.isAbsolute(raw) || raw.startsWith('~') ? raw : `${raw} -> ${resolved}`;
	return `Blocked: ${what} would write outside the workspace (${shown}). Workspace folders: ${roots.join(', ')}. Use a path inside the workspace. If the user asked for a location outside it, tell them and ask them to open that folder or allow it: the setting teenva.agent.allowOutsideWorkspace in the editor, or --allow-dir <folder> in the CLI.`;
}

/** Variables and substitutions other than `$HOME` cannot be resolved here, so they are not judged. */
function unresolvable(text: string): boolean {
	const stripped = text.replace(/^\$\{HOME\}|^\$HOME(?![A-Za-z0-9_])/, '');
	return /[$`]/.test(stripped);
}

function optionValue(args: readonly string[], names: readonly string[]): string | undefined {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (names.includes(arg)) {
			return args[i + 1];
		}
		for (const name of names) {
			if (name.startsWith('--') && arg.startsWith(`${name}=`)) {
				return arg.slice(name.length + 1);
			}
		}
	}
	return undefined;
}

function gitTargets(args: readonly string[]): string[] {
	const words: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === '-C' || arg === '-c') {
			i++;
			continue;
		}
		if (!arg.startsWith('-')) {
			words.push(arg);
		}
	}
	const [sub, first, second] = words;
	if (sub === 'clone' && words.length >= 3) {
		// Flags such as --depth take a value, so the destination is the last word.
		return [words.at(-1)!];
	}
	if (sub === 'init' && first) {
		return [first];
	}
	if (sub === 'worktree' && first === 'add' && second) {
		return [second];
	}
	return [];
}

/** `>`, `>>`, `2>file`, `> file`. Descriptor duplication such as `2>&1` is ignored. */
function redirectTargets(tokens: readonly string[]): { targets: string[]; rest: string[] } {
	const targets: string[] = [];
	const rest: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		const bare = /^\d*>>?$/.exec(token);
		if (bare) {
			const next = tokens[i + 1];
			if (next && !next.startsWith('&')) {
				targets.push(next);
			}
			i++;
			continue;
		}
		const attached = /^\d*>>?(.+)$/.exec(token);
		if (attached) {
			if (!attached[1]!.startsWith('&')) {
				targets.push(attached[1]!);
			}
			continue;
		}
		rest.push(token);
	}
	return { targets, rest };
}

/** Splits on `;`, `&&`, `||`, `|`, `&`, and newlines outside quotes. */
function splitCommand(command: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (quote) {
			current += ch;
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			current += ch;
			continue;
		}
		const next = command[i + 1];
		const redirectAmp = ch === '&' && (command[i - 1] === '>' || next === '>');
		if (ch === ';' || ch === '\n' || ch === '|' || (ch === '&' && !redirectAmp)) {
			parts.push(current);
			current = '';
			if ((ch === '&' || ch === '|') && next === ch) {
				i++;
			}
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts.map(part => part.trim()).filter(part => part.length > 0);
}

function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: string | undefined;
	let started = false;
	for (const ch of input) {
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			started = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (started || current) {
				tokens.push(current);
				current = '';
				started = false;
			}
			continue;
		}
		current += ch;
	}
	if (started || current) {
		tokens.push(current);
	}
	return tokens;
}

function asRecord(value: unknown): Record<string, unknown> {
	if (typeof value === 'string') {
		try {
			const parsed = JSON.parse(value) as unknown;
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
