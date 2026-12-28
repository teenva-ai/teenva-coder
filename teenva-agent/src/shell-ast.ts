import path from 'node:path';
import {
	parseDoubleQuoted,
	parseShell,
	ShellParseError,
	type Command,
	type Redirect,
	type Script,
	type Simple,
	type Word,
} from './shell-parse.ts';

/**
 * Abstract interpreter over the shell AST. It never runs anything. It walks a command string, tracks
 * the working directory and variables the string itself sets, and judges every write-capable command
 * against the workspace roots. A word it cannot resolve is "dynamic": dynamic words are fine where a
 * command only reads, and blocked where a command writes. This is a static guard, not a sandbox.
 */

export interface JudgeContext {
	roots: readonly string[];
	home: string;
	tmpdir: string;
	user: string;
	/** True when a write to this absolute path is allowed (inside the roots or an allowed prefix). */
	allowed(absolute: string): boolean;
	/** True when this absolute path is inside the workspace roots. */
	inRoots(absolute: string): boolean;
	/** The older heuristic judge, used when a nested string does not parse. */
	legacy(source: string, cwd: string): string | undefined;
}

/** An expanded word: `known` is the full text, or null when any part is dynamic. `prefix` is the text before the first dynamic part. */
interface Exp {
	known: string | null;
	prefix: string;
	raw: string;
}

interface State {
	cwd: string | null;
	vars: Map<string, string | null>;
	stack: string[];
	/** True when a `cd` here persists in the user's terminal (top level, not a subshell or `-c`). */
	top: boolean;
}

class Blocked extends Error { }

const STDIN_RAW = '<xargs stdin>';
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);
const READ_GIT = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'grep', 'describe', 'shortlog', 'reflog', 'rev-list', 'cat-file', 'show-ref', 'for-each-ref', 'ls-remote', 'help', 'version', 'whatchanged', 'name-rev', 'merge-base', 'diff-tree', 'diff-files', 'diff-index', 'count-objects', 'check-ignore']);
const FILTERS = new Set(['sort', 'uniq', 'head', 'tail', 'tr', 'grep', 'egrep', 'fgrep', 'cut', 'sed', 'awk', 'tee-not']);
const MAX_DEPTH = 6;

const mk = (known: string): Exp => ({ known, prefix: known, raw: known });
const DYN = (raw: string): Exp => ({ known: null, prefix: '', raw });

export function judgeCommandAst(command: string, cx: JudgeContext, startCwd: string): string | undefined {
	const state: State = { cwd: startCwd, vars: new Map(), stack: [], top: true };
	try {
		judgeSource(command, state, cx, 0);
	} catch (error) {
		if (error instanceof Blocked) {
			return error.message;
		}
		throw error;
	}
	return undefined;
}

/** Throws ShellParseError when the top-level command does not parse; the caller keeps its heuristic. */
export function parseForJudge(command: string): Script {
	return parseShell(command);
}

function judgeSource(source: string, st: State, cx: JudgeContext, depth: number): string | null {
	if (depth > MAX_DEPTH) {
		throw new Blocked('Blocked: shell commands are nested too deeply to check. Run the commands directly, with literal paths inside the workspace.');
	}
	let script: Script;
	try {
		script = parseShell(source);
	} catch (error) {
		if (!(error instanceof ShellParseError)) {
			throw error;
		}
		const fallback = fallbackReason(source, st, cx);
		if (fallback) {
			throw new Blocked(fallback);
		}
		return null;
	}
	return judgeScript(script, st, cx, depth);
}

const WRITE_WORDS = /(^|[\s;&|(`])(rm|rmdir|mv|cp|mkdir|touch|ln|install|dd|tee|truncate|chmod|chown|shred|rsync|unzip|patch|wget)(\s|$)|\bsed\b[^\n]*\s-[a-zA-Z]*i|\bgit\s+(clone|init|worktree)\b|\bcurl\b[^\n]*\s-[a-zA-Z]*[oO]|\btar\b[^\n]*\s-?[a-zA-Z]*[xC]|\bperl\b[^\n]*\s-[a-zA-Z]*i|(^|[^>&0-9])\d*>>?\s*[^&\s]/;

function fallbackReason(source: string, st: State, cx: JudgeContext): string | undefined {
	const legacy = cx.legacy(source, st.cwd ?? cx.roots[0] ?? '');
	if (legacy) {
		return legacy;
	}
	if (WRITE_WORDS.test(source) && /[$`]|\beval\b/.test(source)) {
		return `Blocked: this command could not be parsed and it writes through a variable or command substitution, so it cannot be checked against the workspace. Use a literal path inside the workspace (for example ${cx.roots[0]}/dist) and a simpler command.`;
	}
	return undefined;
}

function fork(st: State, top = false): State {
	return { cwd: st.cwd, vars: new Map(st.vars), stack: [...st.stack], top };
}

// ---------------------------------------------------------------------------------------------
// Walking

function judgeScript(script: Script, st: State, cx: JudgeContext, depth: number): string | null {
	let last: string | null = null;
	for (const item of script.items) {
		const commands = item.pipeline.commands;
		let out: string | null = null;
		commands.forEach((command, index) => {
			const piped = commands.length > 1;
			const scope = piped ? fork(st) : st;
			out = execCommand(command, scope, cx, depth, { commands, index });
		});
		last = commands.length === 1 ? out : null;
	}
	return last;
}

interface PipeInfo {
	commands: Command[];
	index: number;
}

function execCommand(command: Command, st: State, cx: JudgeContext, depth: number, pipe: PipeInfo): string | null {
	switch (command.kind) {
		case 'simple':
			return execSimple(command, st, cx, depth, pipe);
		case 'subshell':
			judgeScript(command.body, fork(st), cx, depth);
			checkRedirects(command.redirects, st, cx, depth);
			return null;
		case 'group':
			judgeScript(command.body, st, cx, depth);
			checkRedirects(command.redirects, st, cx, depth);
			return null;
		case 'cond':
			for (const script of command.scripts) {
				judgeScript(script, st, cx, depth);
			}
			checkRedirects(command.redirects, st, cx, depth);
			return null;
		case 'case':
			expand(command.subject, st, cx, depth);
			for (const clause of command.clauses) {
				judgeScript(clause, st, cx, depth);
			}
			checkRedirects(command.redirects, st, cx, depth);
			return null;
		case 'test':
			expand(command.word, fork(st), cx, depth);
			return null;
		case 'for': {
			const values: Array<string | null> = [];
			if (!command.list) {
				values.push(null);
			} else {
				for (const word of command.list) {
					const only = word.parts.length === 1 ? word.parts[0]! : undefined;
					if (only && only.t === 'cmd' && sourceIsSafe(only.script, st, cx)) {
						values.push(`${cx.roots[0]}/__listed__`);
						continue;
					}
					const exp = expand(word, st, cx, depth);
					if (exp.known === null) {
						values.push(null);
					} else {
						values.push(...braces(exp.known));
					}
				}
				if (values.length === 0) {
					values.push('');
				}
			}
			for (const value of values.slice(0, 32)) {
				st.vars.set(command.name, value);
				judgeScript(command.body, st, cx, depth);
			}
			checkRedirects(command.redirects, st, cx, depth);
			return null;
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Expansion

function expand(word: Word, st: State, cx: JudgeContext, depth: number): Exp {
	let known: string | null = '';
	let prefix = '';
	let dynamic = false;
	word.parts.forEach((part, index) => {
		let value: string | null;
		switch (part.t) {
			case 'lit':
				value = part.text;
				if (index === 0 && !part.quoted && part.text.startsWith('~')) {
					if (part.text === '~' || part.text.startsWith('~/')) {
						value = cx.home + part.text.slice(1);
					} else if (/^~[A-Za-z0-9_-]/.test(part.text)) {
						value = null;
					}
				}
				break;
			case 'var':
				value = expandVar(part, st, cx, depth);
				break;
			case 'cmd': {
				const inner = fork(st);
				value = judgeScript(part.script, inner, cx, depth + 1);
				break;
			}
			case 'proc':
				judgeScript(part.script, fork(st), cx, depth + 1);
				value = null;
				break;
			default:
				value = null;
		}
		if (value === null) {
			dynamic = true;
		} else if (!dynamic) {
			prefix += value;
			known += value;
		}
	});
	return { known: dynamic ? null : known, prefix, raw: word.raw };
}

function lookup(name: string, st: State, cx: JudgeContext): string | null | undefined {
	if (st.vars.has(name)) {
		return st.vars.get(name);
	}
	switch (name) {
		case 'HOME': return cx.home;
		case 'PWD': return st.cwd;
		case 'TMPDIR': return cx.tmpdir;
		case 'USER': case 'LOGNAME': case 'USERNAME': return cx.user;
		case '?': case '$': case '#': case '!': return '0';
		default: return undefined;
	}
}

function expandVar(part: { name: string; op?: string; arg?: string }, st: State, cx: JudgeContext, depth: number): string | null {
	const value = lookup(part.name, st, cx);
	const op = part.op;
	if (!op) {
		return value === undefined ? null : value;
	}
	const argValue = (): string | null => {
		try {
			return expand(parseDoubleQuoted(part.arg ?? '', depth + 1), st, cx, depth + 1).known;
		} catch (error) {
			if (error instanceof ShellParseError) {
				return null;
			}
			throw error;
		}
	};
	switch (op) {
		case ':-': case ':=':
			return value === null ? null : value !== undefined && value !== '' ? value : argValue();
		case '-': case '=':
			return value === null ? null : value !== undefined ? value : argValue();
		case ':+': case '+':
			return value === null ? null : value === undefined || (op === ':+' && value === '') ? '' : argValue();
		case ':?': case '?':
			return value === undefined || value === null ? null : value;
		case '%': case '%%':
			return typeof value === 'string' && part.arg === '/*' ? (value.includes('/') ? value.slice(0, value.lastIndexOf('/')) : value) : null;
		case '##': case '#':
			return typeof value === 'string' && part.arg === '*/' ? value.slice(value.lastIndexOf('/') + 1) : null;
		default:
			return null;
	}
}

/** `{a,b}` brace expansion on a known string. Capped, so a hostile word cannot blow up. */
function braces(text: string, budget = { n: 64 }): string[] {
	const open = text.indexOf('{');
	if (open < 0 || budget.n <= 0) {
		return [text];
	}
	let depth = 0;
	let close = -1;
	const commas: number[] = [];
	for (let i = open; i < text.length; i++) {
		const ch = text[i];
		if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
			if (depth === 0) {
				close = i;
				break;
			}
		} else if (ch === ',' && depth === 1) {
			commas.push(i);
		}
	}
	if (close < 0 || commas.length === 0) {
		const rest = braces(text.slice(open + 1), budget);
		return rest.map(item => text.slice(0, open + 1) + item);
	}
	const pieces: string[] = [];
	let from = open + 1;
	for (const comma of [...commas, close]) {
		pieces.push(text.slice(from, comma));
		from = comma + 1;
	}
	const out: string[] = [];
	for (const piece of pieces) {
		budget.n--;
		for (const tail of braces(text.slice(0, open) + piece + text.slice(close + 1), budget)) {
			out.push(tail);
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Judging targets

function outsideMessage(what: string, shown: string, roots: readonly string[]): string {
	return `Blocked: ${what} would write outside the workspace (${shown}). Workspace folders: ${roots.join(', ')}. Use a path inside the workspace. If the user asked for a location outside it, tell them and ask them to open that folder or allow it: the setting teenva.agent.allowOutsideWorkspace in the editor, or --allow-dir <folder> in the CLI.`;
}

function dynamicMessage(what: string, raw: string, roots: readonly string[]): string {
	if (raw === STDIN_RAW) {
		return `Blocked: ${what} reads its targets from stdin and this check cannot tell where they point. Pipe it from find, ls, or git ls-files limited to a path inside the workspace, or name the targets literally. Workspace folders: ${roots.join(', ')}.`;
	}
	return `Blocked: ${what} target ${JSON.stringify(raw)} comes from a variable or command substitution this check cannot resolve, so it could write outside the workspace. Use a literal path inside the workspace (for example ${roots[0]}/dist) instead of ${raw}, or set the variable in the same command to such a path. Workspace folders: ${roots.join(', ')}.`;
}

function checkTarget(exp: Exp, what: string, st: State, cx: JudgeContext): void {
	if (exp.known === null) {
		const prefix = exp.prefix;
		if (prefix !== '' && (path.isAbsolute(prefix) || st.cwd !== null)) {
			const resolved = path.resolve(st.cwd ?? '/', prefix);
			if (cx.allowed(resolved)) {
				return; // a known folder inside the workspace followed by a name
			}
			throw new Blocked(outsideMessage(what, exp.raw, cx.roots));
		}
		throw new Blocked(dynamicMessage(what, exp.raw, cx.roots));
	}
	for (const alternative of braces(exp.known)) {
		if (!path.isAbsolute(alternative) && st.cwd === null) {
			throw new Blocked(dynamicMessage(what, exp.raw, cx.roots));
		}
		const resolved = path.resolve(st.cwd ?? '/', alternative);
		if (!cx.allowed(resolved)) {
			const shown = exp.raw === alternative && (path.isAbsolute(alternative) || exp.raw.startsWith('~')) ? exp.raw : `${exp.raw === alternative ? alternative : exp.raw} -> ${resolved}`;
			throw new Blocked(outsideMessage(what, shown, cx.roots));
		}
	}
}

const FILE_WRITE_OPS = new Set(['>', '>>', '>|', '&>', '&>>', '<>']);

function checkRedirects(redirects: readonly Redirect[], st: State, cx: JudgeContext, depth: number): void {
	for (const redirect of redirects) {
		if (redirect.op === '<<' || redirect.op === '<<-') {
			judgeHeredocSubstitutions(redirect, st, cx, depth);
			continue;
		}
		const target = expand(redirect.target, fork(st), cx, depth);
		if (redirect.op === '>&' || redirect.op === '<&') {
			if (target.known !== null && /^(\d+|-)-?$/.test(target.known)) {
				continue;
			}
			if (redirect.op === '<&') {
				continue;
			}
			checkTarget(target, 'a redirect', st, cx);
			continue;
		}
		if (FILE_WRITE_OPS.has(redirect.op)) {
			checkTarget(target, 'a redirect', st, cx);
		}
	}
}

function judgeHeredocSubstitutions(redirect: Redirect, st: State, cx: JudgeContext, depth: number): void {
	if (!redirect.body || redirect.bodyQuoted || !/[$`]/.test(redirect.body)) {
		return;
	}
	try {
		expand(parseDoubleQuoted(redirect.body, depth + 1), fork(st), cx, depth);
	} catch (error) {
		if (!(error instanceof ShellParseError)) {
			throw error;
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Simple commands

function execSimple(command: Simple, st: State, cx: JudgeContext, depth: number, pipe: PipeInfo): string | null {
	checkRedirects(command.redirects, st, cx, depth);
	const assigned = new Map<string, string | null>();
	for (const assign of command.assigns) {
		const value = expand(assign.value, st, cx, depth);
		const old = assigned.get(assign.name) ?? lookup(assign.name, st, cx);
		assigned.set(assign.name, assign.append ? (value.known !== null && typeof old === 'string' ? old + value.known : null) : value.known);
	}
	if (command.words.length === 0) {
		for (const [name, value] of assigned) {
			st.vars.set(name, value);
		}
		return null;
	}
	let scope = st;
	if (assigned.size > 0) {
		scope = fork(st, st.top);
		for (const [name, value] of assigned) {
			scope.vars.set(name, value);
		}
	}
	const words = command.words.map(word => expand(word, scope, cx, depth));
	const out = runProgram(words, scope, cx, depth, command, pipe);
	if (scope !== st) {
		st.cwd = scope.cwd;
		st.stack = scope.stack;
	}
	return out;
}

function positionals(args: readonly Exp[], valued: readonly string[] = []): Exp[] {
	const out: Exp[] = [];
	let rest = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (!rest && arg.known === '--') {
			rest = true;
			continue;
		}
		if (!rest && arg.known !== null && arg.known.length > 1 && arg.known.startsWith('-')) {
			if (valued.includes(arg.known)) {
				i++;
			}
			continue;
		}
		out.push(arg);
	}
	return out;
}

function isFlag(arg: Exp, ...names: string[]): boolean {
	return arg.known !== null && names.some(name => arg.known === name || (name.length > 2 && arg.known!.startsWith(`${name}=`)));
}

/** The value of an option given as `-x v`, `--long v`, `--long=v`, or glued to a short option. */
function optionValue(args: readonly Exp[], short: readonly string[], long: readonly string[], glued = false): Exp | undefined {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		const known = arg.known;
		if (known === null) {
			if (glued && short.some(name => arg.prefix.startsWith(name) && arg.prefix.length >= name.length)) {
				return { known: null, prefix: arg.prefix.slice(2), raw: arg.raw.slice(2) };
			}
			continue;
		}
		if (short.includes(known) || long.includes(known)) {
			return args[i + 1];
		}
		for (const name of long) {
			if (known.startsWith(`${name}=`)) {
				return { known: known.slice(name.length + 1), prefix: known.slice(name.length + 1), raw: known.slice(name.length + 1) };
			}
		}
		if (/^-[A-Za-z]+$/.test(known)) {
			const last = `-${known.at(-1)}`;
			if (short.includes(last) && known.length > 2) {
				return args[i + 1]; // -sSo file
			}
		}
		if (glued) {
			for (const name of short) {
				if (known.startsWith(name) && known.length > name.length && !known.startsWith('--') && /^-[A-Za-z]$/.test(name) && name === known.slice(0, 2)) {
					return mk(known.slice(2));
				}
			}
		}
	}
	return undefined;
}

function stripWrapper(program: string, args: Exp[], st: State, cx: JudgeContext, depth: number): { program: string; args: Exp[] } | 'read' | undefined {
	const skipFlags = (valued: readonly string[]): Exp[] => {
		let i = 0;
		while (i < args.length && args[i]!.known !== null && args[i]!.known!.startsWith('-') && args[i]!.known!.length > 1) {
			i += valued.includes(args[i]!.known!) ? 2 : 1;
		}
		return args.slice(i);
	};
	let rest: Exp[];
	switch (program) {
		case 'sudo': case 'doas':
			rest = skipFlags(['-u', '-g', '-C', '-h', '-p', '-r', '-t', '-D', '-U', '-R', '-T']);
			break;
		case 'nohup': case 'time': case 'exec': case 'builtin': case 'setsid': case 'chronic':
			rest = skipFlags(program === 'exec' ? ['-a'] : []);
			break;
		case 'command':
			if (args.some(arg => isFlag(arg, '-v', '-V'))) {
				return 'read';
			}
			rest = skipFlags([]);
			break;
		case 'nice':
			rest = skipFlags(['-n', '--adjustment']);
			break;
		case 'ionice':
			rest = skipFlags(['-c', '-n', '-p']);
			break;
		case 'stdbuf':
			rest = skipFlags(['-i', '-o', '-e']);
			break;
		case 'timeout':
			rest = skipFlags(['-s', '-k', '--signal', '--kill-after']).slice(1);
			break;
		case 'env': {
			let i = 0;
			for (; i < args.length; i++) {
				const known = args[i]!.known;
				if (known === null) {
					break;
				}
				if (known === '-u' || known === '-C' || known === '--chdir' || known === '-S') {
					if (known === '-C' || known === '--chdir') {
						const target = args[i + 1];
						if (target) {
							applyCd(target, st, cx, false);
						}
					}
					if (known === '-S' && args[i + 1]?.known) {
						judgeSource(args[i + 1]!.known!, fork(st), cx, depth + 1);
					}
					i++;
					continue;
				}
				if (known.startsWith('-')) {
					continue;
				}
				const eq = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(known);
				if (eq) {
					st.vars.set(eq[1]!, eq[2]!);
					continue;
				}
				break;
			}
			rest = args.slice(i);
			break;
		}
		default:
			return undefined;
	}
	const [next, ...tail] = rest;
	if (!next || next.known === null) {
		return 'read';
	}
	return { program: next.known, args: tail };
}

function baseName(program: string): string {
	return program.includes('/') ? path.posix.basename(program) : program;
}

function runProgram(words: Exp[], stIn: State, cx: JudgeContext, depth: number, command: Simple | undefined, pipe: PipeInfo | undefined): string | null {
	let st = stIn;
	let first = words[0]!;
	let args = words.slice(1);
	if (first.known === null) {
		return null; // a command name that is itself a variable is not judged
	}
	let program = baseName(first.known);
	for (let guard = 0; guard < 8; guard++) {
		// Wrappers change what runs; env and cd inside them stay scoped to the command.
		const local = ['env', 'sudo', 'doas'].includes(program) ? fork(st, st.top) : st;
		const stripped = stripWrapper(program, args, local, cx, depth);
		if (!stripped) {
			break;
		}
		if (stripped === 'read') {
			return null;
		}
		program = baseName(stripped.program);
		args = stripped.args;
		first = mk(program);
		st = local;
	}
	const known = program;

	if (SHELLS.has(known)) {
		return runShell(args, st, cx, depth, command, pipe);
	}
	switch (known) {
		case 'eval': {
			if (args.some(arg => arg.known === null)) {
				throw new Blocked('Blocked: eval runs a string built from a variable or command substitution, which this check cannot read. Run the command directly with literal paths inside the workspace.');
			}
			judgeSource(args.map(arg => arg.known).join(' '), st, cx, depth + 1);
			return null;
		}
		case 'source': case '.': {
			const file = args[0];
			if (file && (file.raw.startsWith('<(') || file.known === null && /^<\(/.test(file.raw))) {
				throw new Blocked('Blocked: source reads a script produced by a process substitution, which this check cannot read. Write the script to a file inside the workspace and source that file.');
			}
			return null;
		}
		case 'trap': {
			// `trap 'cmd' SIGNAL` runs cmd later. Judge its text now.
			const handler = positionals(args)[0];
			if (handler && handler.known === null) {
				throw new Blocked('Blocked: trap runs a string built from a variable or command substitution, which this check cannot read. Use a literal command with paths inside the workspace.');
			}
			if (handler?.known && !/^(?:-|)$/.test(handler.known)) {
				judgeSource(handler.known, fork(st), cx, depth + 1);
			}
			return null;
		}
		case 'cd': case 'pushd': case 'popd':
			applyCdCommand(known, args, st, cx);
			return null;
		case 'export': case 'declare': case 'typeset': case 'local': case 'readonly':
			for (const arg of positionals(args)) {
				const text = arg.known ?? arg.prefix;
				const eq = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(text);
				if (eq) {
					const value = arg.known !== null ? arg.known.slice(eq[0].length) : null;
					const old = st.vars.get(eq[1]!);
					st.vars.set(eq[1]!, eq[2] ? (value !== null && typeof old === 'string' ? old + value : null) : value);
				}
			}
			return null;
		case 'unset':
			for (const arg of positionals(args)) {
				if (arg.known) {
					st.vars.set(arg.known, '');
				}
			}
			return null;
		case 'read':
			for (const arg of positionals(args, ['-p', '-d', '-n', '-N', '-t', '-u', '-a'])) {
				if (arg.known) {
					st.vars.set(arg.known, null);
				}
			}
			return null;
		case 'xargs':
			runXargs(args, st, cx, depth, command, pipe);
			return null;
		case 'find':
			runFind(args, st, cx, depth);
			return null;
		case 'pwd':
			return st.cwd;
		case 'echo': {
			const items = args.filter(arg => !(arg.known !== null && /^-[neE]+$/.test(arg.known)));
			return items.every(arg => arg.known !== null) ? items.map(arg => arg.known).join(' ') : null;
		}
		case 'printf': {
			const [format, ...rest] = args;
			if (format?.known === undefined || format.known === null) {
				return null;
			}
			if (!format.known.includes('%')) {
				return format.known.replace(/\\n$/, '');
			}
			return /^%s(\\n)?$/.test(format.known) && rest.length === 1 && rest[0]!.known !== null ? rest[0]!.known : null;
		}
		case 'dirname': {
			const [one, ...more] = positionals(args);
			return one && one.known !== null && more.length === 0 ? path.posix.dirname(one.known) : null;
		}
		case 'basename': {
			const [one, suffix] = positionals(args);
			if (!one || one.known === null || (suffix && suffix.known === null)) {
				return null;
			}
			const base = path.posix.basename(one.known);
			return suffix?.known && base.endsWith(suffix.known) && base !== suffix.known ? base.slice(0, -suffix.known.length) : base;
		}
		case 'realpath': case 'readlink': {
			const [one, ...more] = positionals(args, ['--relative-to', '--relative-base']);
			if (!one || one.known === null || more.length > 0 || args.some(arg => isFlag(arg, '--relative-to', '--relative-base')) || st.cwd === null) {
				return null;
			}
			return path.resolve(st.cwd, one.known);
		}
		case 'whoami':
			return cx.user;
		case 'git': {
			if (args.length >= 2 && args[0]!.known === 'rev-parse' && args[1]!.known === '--show-toplevel' && st.cwd !== null) {
				return cx.roots.find(root => cx.inRoots(st.cwd!) && isUnder(root, st.cwd!)) ?? cx.roots[0] ?? null;
			}
			runWriter(known, args, st, cx);
			return null;
		}
		default:
			runWriter(known, args, st, cx);
			return null;
	}
}

function isUnder(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// ---------------------------------------------------------------------------------------------
// cd

function applyCdCommand(program: string, args: Exp[], st: State, cx: JudgeContext): void {
	const before = st.cwd;
	if (program === 'popd') {
		const popped = st.stack.pop();
		st.cwd = popped ?? null;
		return;
	}
	const target = positionals(args)[0];
	if (program === 'pushd' && before !== null) {
		st.stack.push(before);
	}
	if (target?.known === '-') {
		if (st.top) {
			throw new Blocked('Blocked: cd - goes to a directory this check cannot track. Use a path inside the workspace.');
		}
		st.cwd = null;
		return;
	}
	applyCd(target ?? mk('~'), st, cx, true);
	if (before !== null && st.cwd !== before) {
		st.vars.set('OLDPWD', before);
	}
}

function applyCd(target: Exp, st: State, cx: JudgeContext, judge: boolean): void {
	if (target.known === null) {
		st.cwd = null;
		return;
	}
	let known = target.known;
	if (known === '~') {
		known = cx.home;
	}
	if (!path.isAbsolute(known) && st.cwd === null) {
		return;
	}
	const resolved = path.resolve(st.cwd ?? '/', known);
	if (judge && st.top && !cx.allowed(resolved)) {
		throw new Blocked(`Blocked: cd ${resolved} leaves the workspace and the shell keeps that directory for later commands. Stay inside ${cx.roots.join(', ')} and use paths relative to it.`);
	}
	st.cwd = resolved;
}

// ---------------------------------------------------------------------------------------------
// sh -c, | sh, here-docs

function runShell(args: Exp[], st: State, cx: JudgeContext, depth: number, command: Simple | undefined, pipe: PipeInfo | undefined): string | null {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		const known = arg.known;
		if (known === '-o' || known === '+o' || known === '-O') {
			i++;
			continue;
		}
		if (known !== null && /^-[A-Za-z]+$/.test(known) && known.includes('c')) {
			const script = args[i + 1];
			if (!script) {
				return null;
			}
			if (script.known === null) {
				throw new Blocked('Blocked: sh -c runs a string built from a variable or command substitution, which this check cannot read. Run the command directly with literal paths inside the workspace.');
			}
			judgeSource(script.known, fork(st), cx, depth + 1);
			return null;
		}
		if (known !== null && known.startsWith('-')) {
			continue;
		}
		// A script file operand: its contents are not read here.
		if (arg.raw.startsWith('<(') || arg.known === null && /^<\(/.test(arg.raw)) {
			throw new Blocked('Blocked: a shell is asked to run a script produced by a process substitution, which this check cannot read. Write the script to a file inside the workspace and run it.');
		}
		return null;
	}
	// No -c and no file: the shell reads stdin.
	const redirects = command?.redirects ?? [];
	for (const redirect of redirects) {
		if ((redirect.op === '<<' || redirect.op === '<<-') && redirect.body !== undefined) {
			judgeSource(redirect.body, fork(st), cx, depth + 1);
			return null;
		}
		if (redirect.op === '<<<') {
			const text = expand(redirect.target, st, cx, depth);
			if (text.known === null) {
				throw new Blocked('Blocked: a shell reads a string built from a variable or command substitution, which this check cannot read. Run the command directly.');
			}
			judgeSource(text.known, fork(st), cx, depth + 1);
			return null;
		}
		if (redirect.op === '<') {
			return null;
		}
	}
	if (pipe && pipe.index > 0) {
		judgeProducerAsScript(pipe.commands[pipe.index - 1]!, st, cx, depth);
	}
	return null;
}

function judgeProducerAsScript(producer: Command, st: State, cx: JudgeContext, depth: number): void {
	const refuse = (): never => {
		throw new Blocked('Blocked: piping into a shell runs text this check cannot read. Run the commands directly, or write the script to a file inside the workspace and run that file.');
	};
	if (producer.kind !== 'simple' || producer.words.length === 0) {
		refuse();
		return;
	}
	const scope = fork(st);
	const words = producer.words.map(word => expand(word, scope, cx, depth));
	const program = words[0]!.known;
	const args = words.slice(1);
	if (program === 'echo' || program === 'printf') {
		const text = runProgram(words, scope, cx, depth, undefined, undefined);
		if (text === null || args.some(arg => arg.known === null)) {
			refuse();
			return;
		}
		judgeSource(text, fork(st), cx, depth + 1);
		return;
	}
	if (program === 'cat') {
		const heredoc = producer.redirects.find(redirect => redirect.op === '<<' || redirect.op === '<<-');
		const files = positionals(args);
		if (heredoc?.body !== undefined && files.length === 0) {
			judgeSource(heredoc.body, fork(st), cx, depth + 1);
			return;
		}
		if (files.length > 0 && st.cwd !== null && files.every(file => file.known !== null && cx.inRoots(path.resolve(st.cwd!, file.known)))) {
			return;
		}
	}
	refuse();
}

// ---------------------------------------------------------------------------------------------
// xargs and find

/** True when every path the command lists comes from inside the workspace. */
function sourceIsSafe(script: Script, st: State, cx: JudgeContext): boolean {
	if (script.items.length !== 1 || script.items[0]!.pipeline.commands.length !== 1) {
		return false;
	}
	const command = script.items[0]!.pipeline.commands[0]!;
	return command.kind === 'simple' && command.assigns.length === 0 && listsInsideWorkspace(command, st, cx);
}

function listsInsideWorkspace(command: Simple, st: State, cx: JudgeContext): boolean {
	const scope = fork(st);
	let words: Exp[];
	try {
		words = command.words.map(word => expand(word, scope, cx, 0));
	} catch (error) {
		if (error instanceof Blocked) {
			return false;
		}
		throw error;
	}
	const program = words[0]?.known;
	const args = words.slice(1);
	const cwd = st.cwd;
	const inside = (exp: Exp | undefined): boolean => {
		if (!exp) {
			return cwd !== null && cx.inRoots(cwd);
		}
		if (exp.known === null || (!path.isAbsolute(exp.known) && cwd === null)) {
			return false;
		}
		return cx.inRoots(path.resolve(cwd ?? '/', exp.known));
	};
	const allInside = (list: Exp[]): boolean => list.length === 0 ? inside(undefined) : list.every(item => inside(item));
	switch (program) {
		case 'find': {
			const operands: Exp[] = [];
			for (const arg of args) {
				if (arg.known === null || !arg.known.startsWith('-') && !['(', '!'].includes(arg.known)) {
					operands.push(arg);
				} else {
					break;
				}
			}
			return allInside(operands);
		}
		case 'ls':
			return allInside(positionals(args));
		case 'git': {
			const sub = positionals(args).find(arg => arg.known !== null && /^[a-z-]+$/.test(arg.known));
			const dir = optionValue(args, ['-C'], []);
			return !!sub && ['ls-files', 'ls-tree', 'status', 'diff', 'log', 'show'].includes(sub.known!) && (dir ? inside(dir) : inside(undefined));
		}
		case 'fd': case 'fdfind':
			return allInside(positionals(args).slice(1));
		case 'rg': case 'grep': case 'egrep': case 'fgrep': {
			const listing = args.some(arg => arg.known !== null && (/^-[A-Za-z]*[lL]/.test(arg.known) || arg.known === '--files-with-matches' || arg.known === '--files'));
			if (!listing) {
				return false;
			}
			const rest = positionals(args, ['-e', '-f', '-g', '--glob', '-t', '--type']);
			const paths = args.some(arg => arg.known === '--files') ? rest : rest.slice(1);
			return allInside(paths);
		}
		default:
			return false;
	}
}

type StdinSource = { kind: 'safe' } | { kind: 'literal'; words: string[] } | { kind: 'unsafe' };

function stdinSource(pipe: PipeInfo | undefined, command: Simple | undefined, fileOption: Exp | undefined, st: State, cx: JudgeContext, depth: number): StdinSource {
	if (pipe && pipe.index > 0) {
		for (let j = pipe.index - 1; j >= 0; j--) {
			const producer = pipe.commands[j]!;
			if (producer.kind !== 'simple' || producer.words.length === 0) {
				return { kind: 'unsafe' };
			}
			let words: Exp[];
			try {
				words = producer.words.map(word => expand(word, fork(st), cx, depth));
			} catch (error) {
				if (error instanceof Blocked) {
					return { kind: 'unsafe' };
				}
				throw error;
			}
			const program = words[0]!.known;
			if (program === 'echo' || program === 'printf') {
				const args = words.slice(1);
				const text = runProgram(words, fork(st), cx, depth, undefined, undefined);
				if (text === null || args.some(arg => arg.known === null)) {
					return { kind: 'unsafe' };
				}
				return { kind: 'literal', words: text.split(/\s+/).filter(Boolean) };
			}
			if (program !== null && FILTERS.has(program) && (program !== 'grep' && program !== 'egrep' && program !== 'fgrep' || !producer.words.some(word => word.parts.some(part => part.t === 'lit' && /^-[A-Za-z]*[lL]$/.test(part.text))))) {
				continue; // a filter: look at what feeds it
			}
			return listsInsideWorkspace(producer, st, cx) ? { kind: 'safe' } : { kind: 'unsafe' };
		}
		return { kind: 'unsafe' };
	}
	if (fileOption) {
		return fileOption.known !== null && st.cwd !== null && cx.inRoots(path.resolve(st.cwd, fileOption.known)) ? { kind: 'safe' } : { kind: 'unsafe' };
	}
	for (const redirect of command?.redirects ?? []) {
		if (redirect.op === '<') {
			const target = expand(redirect.target, fork(st), cx, depth);
			return target.known !== null && st.cwd !== null && cx.inRoots(path.resolve(st.cwd, target.known)) ? { kind: 'safe' } : { kind: 'unsafe' };
		}
		if (redirect.op === '<<<') {
			const target = expand(redirect.target, fork(st), cx, depth);
			return target.known === null ? { kind: 'unsafe' } : { kind: 'literal', words: target.known.split(/\s+/).filter(Boolean) };
		}
		if ((redirect.op === '<<' || redirect.op === '<<-') && redirect.body !== undefined && (redirect.bodyQuoted || !/[$`]/.test(redirect.body))) {
			return { kind: 'literal', words: redirect.body.split(/\s+/).filter(Boolean) };
		}
	}
	return { kind: 'unsafe' };
}

const XARGS_VALUED = ['-n', '-I', '-P', '-L', '-d', '-s', '-E', '-a', '-l', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace', '--max-lines', '--max-chars', '--eof'];

function runXargs(args: Exp[], st: State, cx: JudgeContext, depth: number, command: Simple | undefined, pipe: PipeInfo | undefined): void {
	let i = 0;
	let replace: string | undefined;
	let fileOption: Exp | undefined;
	for (; i < args.length; i++) {
		const known = args[i]!.known;
		if (known === null || !known.startsWith('-') || known === '-') {
			break;
		}
		if (known === '--') {
			i++;
			break;
		}
		if (known === '-I' || known === '--replace') {
			replace = args[i + 1]?.known ?? '{}';
			i++;
		} else if (known.startsWith('-I') && known.length > 2) {
			replace = known.slice(2);
		} else if (known.startsWith('--replace=')) {
			replace = known.slice(10);
		} else if (known === '-i') {
			replace = '{}';
		} else if (known === '-a' || known === '--arg-file') {
			fileOption = args[i + 1];
			i++;
		} else if (known.startsWith('--arg-file=')) {
			fileOption = mk(known.slice(11));
		} else if (XARGS_VALUED.includes(known)) {
			i++;
		}
	}
	const rest = args.slice(i);
	if (rest.length === 0) {
		return;
	}
	const source = stdinSource(pipe, command, fileOption, st, cx, depth);
	const synthetic = `${cx.roots[0]}/__xargs_stdin__`;
	const inputs: Exp[] = source.kind === 'safe' ? [mk(synthetic)] : source.kind === 'literal' ? source.words.map(mk) : [DYN(STDIN_RAW)];
	const runs: Exp[][] = [];
	if (replace) {
		const needle = replace;
		for (const input of inputs) {
			runs.push(rest.map(word => word.known !== null && word.known.includes(needle)
				? (input.known === null ? DYN(STDIN_RAW) : mk(word.known.split(needle).join(input.known)))
				: word));
		}
	} else {
		runs.push([...rest, ...inputs]);
	}
	for (const words of runs) {
		const scope = fork(st, false);
		if (source.kind === 'safe') {
			scope.vars.set('@', synthetic);
			scope.vars.set('*', synthetic);
			scope.vars.set('1', synthetic);
		}
		runProgram(words, scope, cx, depth + 1, undefined, undefined);
	}
}

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const FIND_FILE_OUT = new Set(['-fprint', '-fprint0', '-fprintf', '-fls']);

function runFind(args: Exp[], st: State, cx: JudgeContext, depth: number): void {
	const operands: Exp[] = [];
	let i = 0;
	for (; i < args.length; i++) {
		const arg = args[i]!;
		if (arg.known !== null && (arg.known.startsWith('-') || arg.known === '(' || arg.known === '!')) {
			break;
		}
		operands.push(arg);
	}
	const roots = operands.length > 0 ? operands : [mk('.')];
	for (; i < args.length; i++) {
		const known = args[i]!.known;
		if (known === '-delete') {
			for (const root of roots) {
				checkTarget(root, 'find -delete', st, cx);
			}
		} else if (known !== null && FIND_FILE_OUT.has(known) && args[i + 1]) {
			checkTarget(args[i + 1]!, `find ${known}`, st, cx);
		} else if (known !== null && FIND_EXEC.has(known)) {
			const words: Exp[] = [];
			let j = i + 1;
			for (; j < args.length; j++) {
				const word = args[j]!;
				if (word.known === ';' || word.known === '+') {
					break;
				}
				words.push(word);
			}
			i = j;
			if (words.length === 0) {
				continue;
			}
			for (const root of roots) {
				const found: Exp = root.known !== null
					? mk(path.join(path.resolve(st.cwd ?? '/', root.known), '__found__'))
					: { known: null, prefix: root.prefix ? `${root.prefix}/` : '', raw: root.raw };
				const mapped = words.map(word => word.known !== null && word.known.includes('{}')
					? (found.known === null ? { known: null, prefix: found.prefix, raw: word.raw } : mk(word.known.split('{}').join(found.known)))
					: word);
				runProgram(mapped, fork(st, false), cx, depth + 1, undefined, undefined);
			}
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Programs that write

function runWriter(program: string, args: Exp[], st: State, cx: JudgeContext): void {
	const check = (targets: Array<Exp | undefined>, what = program, at: State = st) => {
		for (const target of targets) {
			if (target) {
				checkTarget(target, what, at, cx);
			}
		}
	};
	switch (program) {
		case 'mkdir': case 'touch': case 'rm': case 'rmdir': case 'unlink': case 'mv': case 'truncate': case 'tee': case 'shred': case 'mkfifo':
			check(positionals(args, program === 'truncate' ? ['-s', '-r', '--size', '--reference'] : program === 'touch' ? ['-d', '-r', '-t', '--date', '--reference'] : program === 'mkdir' ? ['-m', '--mode'] : program === 'mv' ? ['-t', '--target-directory', '-S', '--suffix'] : []));
			if (program === 'mv') {
				check([optionValue(args, ['-t'], ['--target-directory'])]);
			}
			return;
		case 'chmod': case 'chown': case 'chgrp': {
			// `chmod -x f` and `chmod -w f` take the dash-prefixed mode as the mode operand, not as an option.
			const modeIndex = program === 'chmod' ? args.findIndex(arg => arg.known !== null && /^-[rwxXst]+$/.test(arg.known) && arg.known !== '-r') : -1;
			const scoped = modeIndex >= 0 ? args.filter((_, index) => index !== modeIndex) : args;
			const items = positionals(scoped, ['--reference']);
			check(args.some(arg => isFlag(arg, '--reference')) || modeIndex >= 0 ? items : items.slice(1));
			return;
		}
		case 'cp': case 'rsync': case 'install': case 'ln': {
			const directory = optionValue(args, ['-t'], ['--target-directory']);
			const items = positionals(args, program === 'install' ? ['-m', '-o', '-g', '-t', '-S', '--mode', '--owner', '--group', '--target-directory'] : ['-t', '--target-directory']);
			if (directory) {
				check([directory]);
			} else if (program === 'install' && args.some(arg => isFlag(arg, '-d', '--directory'))) {
				check(items);
			} else if (items.length >= 2) {
				check([items.at(-1)]);
			}
			return;
		}
		case 'dd':
			check(args.filter(arg => (arg.known ?? arg.prefix).startsWith('of=')).map(arg => ({ known: arg.known === null ? null : arg.known.slice(3), prefix: arg.prefix.slice(3), raw: arg.raw.slice(3) })));
			return;
		case 'sed': {
			const inPlace = args.some(arg => arg.known !== null && (/^-[A-Za-z]*i/.test(arg.known) || arg.known.startsWith('--in-place')));
			if (inPlace) {
				const scripted = args.some(arg => arg.known === '-e' || arg.known === '-f' || (arg.known ?? '').startsWith('--expression') || (arg.known ?? '').startsWith('--file'));
				const items = positionals(args, ['-e', '-f', '--expression', '--file']);
				check(scripted ? items : items.slice(1));
			}
			return;
		}
		case 'perl': {
			const inPlace = args.some(arg => arg.known !== null && /^-[A-Za-z]*i/.test(arg.known) && !arg.known.startsWith('--'));
			if (inPlace) {
				const scripted = args.some(arg => arg.known !== null && /^-[A-Za-z]*[eE]$/.test(arg.known));
				const items = positionals(args, ['-e', '-E']);
				check(scripted ? items : items.slice(1));
			}
			return;
		}
		case 'patch': {
			const directory = optionValue(args, ['-d'], ['--directory']);
			const output = optionValue(args, ['-o'], ['--output']);
			const items = positionals(args, ['-d', '-o', '-p', '-i', '-r', '--directory', '--output']);
			check([directory ?? mk('.'), output, items[0]]);
			return;
		}
		case 'tar': {
			const first = args[0]?.known;
			const cluster = first && /^-?[A-Za-z]+$/.test(first) ? first.replace(/^-/, '') : '';
			const extract = cluster.includes('x') || args.some(arg => isFlag(arg, '--extract', '--get'));
			const create = cluster.includes('c') || args.some(arg => isFlag(arg, '--create'));
			const directory = optionValue(args, ['-C'], ['--directory'], true);
			if (directory) {
				check([directory]);
			}
			if (extract && !directory) {
				check([mk('.')]);
			}
			if (create) {
				const file = optionValue(args, ['-f'], ['--file']) ?? (cluster.includes('f') ? args[1] : undefined);
				if (file && file.known !== '-') {
					check([file]);
				}
			}
			return;
		}
		case 'zip':
			check([positionals(args, ['-x', '-i', '-b', '-t', '-tt', '-P'])[0]]);
			return;
		case 'unzip': {
			if (args.some(arg => arg.known !== null && /^-[A-Za-z]*[lpvtZz]/.test(arg.known) && !arg.known.startsWith('-d'))) {
				return;
			}
			check([optionValue(args, ['-d'], [], true) ?? mk('.')]);
			return;
		}
		case 'curl': {
			const output = optionValue(args, ['-o'], ['--output', '--output-dir'], true);
			const dir = optionValue(args, [], ['--output-dir']);
			if (output) {
				check([output]);
			}
			if (dir) {
				check([dir]);
			}
			if (args.some(arg => arg.known !== null && (arg.known === '--remote-name' || arg.known === '--remote-name-all' || /^-[A-Za-z]*[OJ]/.test(arg.known) && !arg.known.startsWith('--')))) {
				check([mk('.')]);
			}
			return;
		}
		case 'wget': {
			const output = optionValue(args, ['-O'], ['--output-document'], true);
			const directory = optionValue(args, ['-P'], ['--directory-prefix'], true);
			if (output?.known === '-' ) {
				return;
			}
			check([output, directory]);
			if (!output && !args.some(arg => isFlag(arg, '--spider'))) {
				check([directory ?? mk('.')]);
			}
			return;
		}
		case 'git':
			runGit(args, st, cx);
			return;
		default:
			return;
	}
}

function runGit(args: Exp[], st: State, cx: JudgeContext): void {
	const globals: Exp[] = [];
	let i = 0;
	let directory: Exp | undefined;
	for (; i < args.length; i++) {
		const arg = args[i]!;
		const known = arg.known;
		if (known === '-C' || known === '--git-dir' || known === '--work-tree') {
			const value = args[i + 1];
			if (known === '-C' && value) {
				directory = value;
			}
			if (known !== '-C' && value) {
				globals.push(value);
			}
			i++;
			continue;
		}
		if (known === '-c' || known === '--exec-path' || known === '--namespace') {
			i++;
			continue;
		}
		if (known !== null && (known.startsWith('--git-dir=') || known.startsWith('--work-tree='))) {
			globals.push(mk(known.slice(known.indexOf('=') + 1)));
			continue;
		}
		if (known !== null && known.startsWith('-')) {
			continue;
		}
		break;
	}
	const sub = args[i]?.known;
	const tail = args.slice(i + 1);
	if (sub !== undefined && sub !== null && READ_GIT.has(sub)) {
		return;
	}
	if (directory) {
		checkTarget(directory, 'git -C', st, cx);
	}
	for (const value of globals) {
		checkTarget(value, 'git', st, cx);
	}
	const at: State = directory && directory.known !== null && st.cwd !== null ? { ...st, cwd: path.resolve(st.cwd, directory.known) } : st;
	const words = positionals(tail, ['-b', '-B', '--branch', '--depth', '-o', '--origin', '--reference', '-j', '--jobs', '--template', '-c', '--config', '--separate-git-dir', '--shallow-since']);
	if (sub === 'clone') {
		checkTarget(words.length >= 2 ? words.at(-1)! : mk('.'), 'git clone', at, cx);
	} else if (sub === 'init') {
		checkTarget(words[0] ?? mk('.'), 'git init', at, cx);
	} else if (sub === 'worktree' && words[0]?.known === 'add' && words[1]) {
		checkTarget(words[1], 'git worktree add', at, cx);
	}
}
