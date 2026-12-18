import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandBoundaryReason, isInsideRoots, type BoundaryOptions } from './workspace-boundary.ts';
import { ShellParseError, parseShell, type Simple } from './shell-parse.ts';
import { DYNAMIC_PLACEHOLDER, ScanBlock, languageForFile, languageForProgram, scanProgram, type ScanHost, type ScanLang, type ScanValue } from './script-scan.ts';

/**
 * "A script the model writes, then runs" (6.4.F3, part 2).
 *
 * The ledger remembers the text of scripts the model wrote this session (file tools and heredoc/redirect
 * terminal commands). When a terminal command runs one of them (`bash x.sh`, `./x.sh`, `python x.py`,
 * `node x.js`, `python -c '...'`, ...), the script text is judged against the workspace boundary before it runs.
 *
 * It is a static text scan, not a sandbox. Only scripts the model wrote are judged. A script that already
 * existed on disk and that the model did not touch (a test runner, a build script) runs without a scan.
 */

export const MAX_LEDGER_ENTRIES = 64;
export const MAX_SCRIPT_BYTES = 200_000;

/** `TEENVA_SCRIPT_SCAN=0` (or `false`/`off`) turns the written-then-run scan off. */
export function scriptScanEnabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|false|off|no)$/i.test((env.TEENVA_SCRIPT_SCAN ?? '').trim());
}

export interface LedgerEntry {
	text: string;
	/** True when only edited fragments are known. The run check then reads the file from disk. */
	partial: boolean;
}

export class ScriptLedger {
	private readonly entries = new Map<string, LedgerEntry>();

	private readonly maxEntries: number;
	private readonly maxBytes: number;

	constructor(maxEntries = MAX_LEDGER_ENTRIES, maxBytes = MAX_SCRIPT_BYTES) {
		this.maxEntries = maxEntries;
		this.maxBytes = maxBytes;
	}

	get size(): number {
		return this.entries.size;
	}

	get(file: string): LedgerEntry | undefined {
		return this.entries.get(path.resolve(file));
	}

	/** Replaces the entry (a whole file write). */
	set(file: string, text: string, partial = false): void {
		this.put(path.resolve(file), { text: text.slice(0, this.maxBytes), partial });
	}

	/** Adds text to the entry (an append, or an edit fragment). */
	append(file: string, text: string, partial: boolean): void {
		const key = path.resolve(file);
		const previous = this.entries.get(key);
		const joined = previous ? `${previous.text}\n${text}` : text;
		this.put(key, { text: joined.slice(0, this.maxBytes), partial: previous ? previous.partial && partial : partial });
	}

	clear(): void {
		this.entries.clear();
	}

	private put(key: string, entry: LedgerEntry): void {
		this.entries.delete(key);
		this.entries.set(key, entry);
		while (this.entries.size > this.maxEntries) {
			this.entries.delete(this.entries.keys().next().value as string);
		}
	}
}

const SCRIPT_EXTENSIONS = new Set(['.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.cjs', '.ts', '.rb', '.pl', '.php']);

/** A file the run check could execute: a known script extension or a shebang line. */
export function looksLikeScript(file: string, text: string): boolean {
	if (SCRIPT_EXTENSIONS.has(path.extname(file).toLowerCase())) {
		return true;
	}
	return /^#!/.test(text) && languageForFile(file, text.split('\n', 1)[0]!) !== undefined;
}

// ---------------------------------------------------------------------------------------------
// File tools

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

function resolveFile(raw: string, base: string): string | undefined {
	const text = raw.trim();
	if (!text || (/^[a-z][a-z0-9+.-]+:/i.test(text) && !/^[a-z]:[\\/]/i.test(text))) {
		return undefined;
	}
	if (text === '~' || text.startsWith('~/')) {
		return path.join(os.homedir(), text.slice(2));
	}
	return path.resolve(base, text);
}

/** Records the script text a file tool call writes. Other tools are ignored. */
export function recordToolWrite(ledger: ScriptLedger, toolName: string, input: unknown, base: string): void {
	const name = toolName.replace(/^copilot_/, '');
	const record = asRecord(input);
	const file = typeof record.filePath === 'string' ? resolveFile(record.filePath, base) : undefined;
	if (/^(create_?file|createFile)$/i.test(name)) {
		if (file && typeof record.content === 'string' && looksLikeScript(file, record.content)) {
			ledger.set(file, record.content);
		}
		return;
	}
	if (/^(replace_?string_?in_?file|replaceString)$/i.test(name)) {
		recordFragment(ledger, file, record.newString ?? record.new_string);
		return;
	}
	if (/^(insert_?edit_?into_?file|insertEdit)$/i.test(name)) {
		recordFragment(ledger, file, record.code);
		return;
	}
	if (/^(multi_?replace_?string_?in_?file|multiReplaceString)$/i.test(name)) {
		const list = Array.isArray(record.replacements) ? record.replacements : [];
		for (const item of list) {
			const entry = asRecord(item);
			const target = typeof entry.filePath === 'string' ? resolveFile(entry.filePath, base) : file;
			recordFragment(ledger, target, entry.newString ?? entry.new_string);
		}
		return;
	}
	if (/^(apply_?patch|applyPatch)$/i.test(name) && typeof record.input === 'string') {
		recordPatch(ledger, record.input, base);
	}
}

function recordFragment(ledger: ScriptLedger, file: string | undefined, text: unknown): void {
	if (!file || typeof text !== 'string' || text === '') {
		return;
	}
	if (ledger.get(file) || looksLikeScript(file, text)) {
		ledger.append(file, text, true);
	}
}

function recordPatch(ledger: ScriptLedger, patch: string, base: string): void {
	let file: string | undefined;
	let added = false;
	let lines: string[] = [];
	const flush = () => {
		if (file && lines.length > 0) {
			const text = lines.join('\n');
			if (added) {
				if (looksLikeScript(file, text)) {
					ledger.set(file, text);
				}
			} else {
				recordFragment(ledger, file, text);
			}
		}
		file = undefined;
		lines = [];
	};
	for (const line of patch.split('\n')) {
		const header = /^\*\*\* (Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line);
		if (header) {
			flush();
			file = header[1] === 'Delete File' ? undefined : resolveFile(header[2]!, base);
			added = header[1] === 'Add File';
			continue;
		}
		if (file && line.startsWith('+')) {
			lines.push(line.slice(1));
		}
	}
	flush();
}

// ---------------------------------------------------------------------------------------------
// Terminal commands: heredocs, redirects, tee

const HEREDOC = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([A-Za-z_][A-Za-z0-9_]*))/g;

interface Heredoc { start: number; end: number; body: string; head: string; tail: string }

/** Finds heredocs. `head` is the text of the command line before `<<`, `tail` the rest of that line. */
function findHeredocs(command: string): Heredoc[] {
	const found: Heredoc[] = [];
	HEREDOC.lastIndex = 0;
	let cursor = 0;
	for (let m = HEREDOC.exec(command); m; m = HEREDOC.exec(command)) {
		if (m.index < cursor) {
			continue;
		}
		const tag = m[2] ?? m[3] ?? m[4]!;
		const lineEnd = command.indexOf('\n', m.index);
		if (lineEnd < 0) {
			continue;
		}
		const lines = command.slice(lineEnd + 1).split('\n');
		const indent = m[1] === '-';
		const bodyLines: string[] = [];
		let closed = -1;
		for (let i = 0; i < lines.length; i++) {
			const probe = indent ? lines[i]!.replace(/^\t+/, '') : lines[i]!;
			if (probe.replace(/\r$/, '') === tag) {
				closed = i;
				break;
			}
			bodyLines.push(indent ? lines[i]!.replace(/^\t+/, '') : lines[i]!);
		}
		if (closed < 0) {
			continue; // unterminated: treat the rest as the body
		}
		const lineStart = command.lastIndexOf('\n', m.index - 1) + 1;
		const consumed = lines.slice(0, closed + 1).join('\n').length;
		const end = lineEnd + 1 + consumed;
		cursor = end;
		found.push({
			start: lineEnd + 1,
			end,
			body: bodyLines.join('\n'),
			head: command.slice(lineStart, m.index),
			tail: command.slice(m.index + m[0].length, lineEnd),
		});
	}
	return found;
}

/** The command with every heredoc body removed, so its lines are not read as commands. */
export function stripHeredocBodies(command: string): string {
	const docs = findHeredocs(command);
	if (docs.length === 0) {
		return command;
	}
	let out = '';
	let at = 0;
	for (const doc of docs) {
		out += command.slice(at, doc.start);
		at = doc.end;
	}
	return out + command.slice(at);
}

export interface TerminalWrite { file: string; text: string; append: boolean }

/** Files a terminal command writes with literal content. Relative paths resolve against `cwd`. */
export function terminalWrites(command: string, cwd: string): TerminalWrite[] {
	const writes: TerminalWrite[] = [];
	for (const doc of findHeredocs(command)) {
		const line = `${doc.head} ${doc.tail}`;
		const redirect = /(?:^|[\s;&|])\d?(>>?)\s*("[^"$`]+"|'[^']+'|[^\s;&|<>()]+)/.exec(line);
		const tee = /\btee\s+(-a\s+)?("[^"$`]+"|'[^']+'|[^\s;&|<>()-][^\s;&|<>()]*)/.exec(line);
		const target = redirect ? { append: redirect[1] === '>>', raw: redirect[2]! } : tee ? { append: Boolean(tee[1]), raw: tee[2]! } : undefined;
		if (!target || !/\b(?:cat|tee)\b/.test(line)) {
			continue;
		}
		const file = resolveFile(unquote(target.raw), cwdBefore(command, doc.start, cwd));
		if (file) {
			writes.push({ file, text: doc.body, append: target.append });
		}
	}
	const rest = stripHeredocBodies(command);
	const echo = /(?:^|[;&|\n]\s*)(echo|printf)\s+((?:-[neE]+\s+)*)("(?:[^"\\]|\\.)*"|'[^']*')\s*(>>?)\s*("[^"$`]+"|'[^']+'|[^\s;&|<>()]+)/g;
	for (let m = echo.exec(rest); m; m = echo.exec(rest)) {
		const quote = m[3]![0]!;
		let text = m[3]!.slice(1, -1);
		if (quote === '"') {
			text = text.replace(/\\(["\\$`])/g, '$1');
		}
		if (m[1] === 'printf' || /e/.test(m[2]!)) {
			text = text.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
		}
		const file = resolveFile(unquote(m[5]!), cwdBefore(rest, m.index, cwd));
		if (file) {
			writes.push({ file, text: m[1] === 'echo' && !/n/.test(m[2]!) ? `${text}\n` : text, append: m[4] === '>>' });
		}
	}
	const piped = /(?:echo|printf)\s+(?:-[neE]+\s+)*("(?:[^"\\]|\\.)*"|'[^']*')\s*\|\s*(?:sudo\s+)?tee\s+(-a\s+)?("[^"$`]+"|'[^']+'|[^\s;&|<>()-][^\s;&|<>()]*)/g;
	for (let m = piped.exec(rest); m; m = piped.exec(rest)) {
		const file = resolveFile(unquote(m[3]!), cwdBefore(rest, m.index, cwd));
		if (file) {
			writes.push({ file, text: m[1]!.slice(1, -1).replace(/\\n/g, '\n'), append: Boolean(m[2]) });
		}
	}
	return writes;
}

function unquote(raw: string): string {
	return /^(["']).*\1$/s.test(raw) ? raw.slice(1, -1) : raw;
}

/** The directory in effect at `index`, following simple `cd dir` segments before it. */
function cwdBefore(command: string, index: number, cwd: string): string {
	let current = cwd;
	const before = command.slice(0, index);
	const re = /(?:^|[;&|\n]\s*)cd\s+("[^"$`]+"|'[^']+'|[^\s;&|$`]+)/g;
	for (let m = re.exec(before); m; m = re.exec(before)) {
		current = path.resolve(current, unquote(m[1]!).replace(/^~(?=\/|$)/, os.homedir()));
	}
	return current;
}

/** Records every literal-content write of a terminal command that looks like a script. */
export function recordTerminalWrites(ledger: ScriptLedger, command: string, cwd: string): void {
	for (const write of terminalWrites(command, cwd)) {
		if (!looksLikeScript(write.file, write.text) && !ledger.get(write.file)) {
			continue;
		}
		if (write.append) {
			ledger.append(write.file, write.text, false);
		} else {
			ledger.set(write.file, write.text);
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Run detection

export type RunKind = { kind: 'file'; file: string; lang: ScanLang | 'shell' | undefined; display: string; cwd: string }
	| { kind: 'inline'; lang: ScanLang; code: string; display: string; cwd: string };

const SHELLS = /^(?:ba|z|da|k|a)?sh$/;
const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'nice', 'stdbuf', 'builtin']);

function splitSegments(command: string): { text: string; index: number }[] {
	const parts: { text: string; index: number }[] = [];
	let current = '';
	let start = 0;
	let quote: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (quote) {
			current += ch;
			if (ch === '\\' && quote === '"') {
				current += command[++i] ?? '';
			} else if (ch === quote) {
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
			parts.push({ text: current, index: start });
			current = '';
			if ((ch === '&' || ch === '|') && next === ch) {
				i++;
			}
			start = i + 1;
			continue;
		}
		current += ch;
	}
	parts.push({ text: current, index: start });
	return parts.map(p => ({ text: p.text.trim(), index: p.index })).filter(p => p.text !== '');
}

function words(segment: string): string[] {
	const out: string[] = [];
	let current = '';
	let quote: string | undefined;
	let started = false;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i]!;
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
				current += segment[++i];
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			started = true;
		} else if (ch === '\\' && i + 1 < segment.length) {
			current += segment[++i];
			started = true;
		} else if (/\s/.test(ch)) {
			if (started || current) {
				out.push(current);
				current = '';
				started = false;
			}
		} else {
			current += ch;
		}
	}
	if (started || current) {
		out.push(current);
	}
	return out;
}

/** Strips redirections (`> file`, `2>&1`, `< in`) from a word list. */
function dropRedirects(tokens: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		if (/^\d*[<>]+&?\d*-?$/.test(token)) {
			if (!/&\d*-?$/.test(token)) {
				i++;
			}
			continue;
		}
		if (/^\d*[<>]/.test(token)) {
			continue;
		}
		out.push(token);
	}
	return out;
}

/** Script runs in a terminal command. Heredoc bodies are not commands and are skipped. */
export function detectScriptRuns(command: string, startCwd: string): RunKind[] {
	const text = stripHeredocBodies(command);
	const runs: RunKind[] = [];
	let cwd = startCwd;
	for (const segment of splitSegments(text)) {
		let tokens = dropRedirects(words(segment.text));
		while (tokens.length > 0 && (PREFIX_WORDS.has(tokens[0]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]!))) {
			tokens = tokens.slice(1);
		}
		const program = tokens[0];
		if (!program) {
			continue;
		}
		const args = tokens.slice(1);
		const base = program.replace(/^.*\//, '');
		if (program === 'cd' || program === 'pushd') {
			const target = args.find(a => !a.startsWith('-'));
			if (target && !/[$`]/.test(target)) {
				cwd = path.resolve(cwd, target.replace(/^~(?=\/|$)/, os.homedir()));
			}
			continue;
		}
		if (program === 'source' || program === '.') {
			const file = args[0];
			if (file && !/[$`]/.test(file)) {
				runs.push({ kind: 'file', file: path.resolve(cwd, file), lang: 'shell', display: file, cwd });
			}
			continue;
		}
		if (SHELLS.test(base)) {
			const file = firstFileArg(args, ['-c'], ['-o', '-O', '--rcfile', '--init-file']);
			if (file && !/[$`]/.test(file)) {
				runs.push({ kind: 'file', file: path.resolve(cwd, file), lang: 'shell', display: file, cwd });
			}
			continue; // `bash -c` is judged by commandBoundaryReason
		}
		const lang = languageForProgram(base);
		if (lang) {
			const inline = inlineFlag(lang, args);
			if (inline !== undefined) {
				if (inline.length > 0) {
					runs.push({ kind: 'inline', lang, code: inline, display: `${base} ${lang === 'php' ? '-r' : lang === 'python' ? '-c' : '-e'}`, cwd });
				}
				continue;
			}
			let rest = args;
			if ((base === 'deno' || base === 'bun') && rest[0] === 'run') {
				rest = rest.slice(1);
			}
			if (args.some(a => a === '-m' || a === '--version' || a === '-V' || a === '-v')) {
				continue;
			}
			const file = firstFileArg(rest, [], ['-W', '-X', '-r', '--require', '--loader', '--import', '-I', '-C', '-l', '-M']);
			if (file && !/[$`]/.test(file)) {
				runs.push({ kind: 'file', file: path.resolve(cwd, file), lang, display: file, cwd });
			}
			continue;
		}
		if (program.includes('/') && !/[$`]/.test(program)) {
			runs.push({ kind: 'file', file: path.resolve(cwd, program), lang: undefined, display: program, cwd });
		}
	}
	return runs;
}

/** The text of a word made only of literals, or undefined when it holds a variable or substitution. */
function literalWord(word: Simple['words'][number]): string | undefined {
	let text = '';
	for (const part of word.parts) {
		if (part.t !== 'lit') {
			return undefined;
		}
		text += part.text;
	}
	return text;
}

/**
 * `python - <<EOF ... EOF`, `node <<'EOF' ...` and `python <<< "code"`: an interpreter that reads its program from
 * stdin. The program text is the here-doc body, so it is judged like `python -c`.
 */
export function stdinProgramRuns(command: string, cwd: string): RunKind[] {
	let script;
	try {
		script = parseShell(command);
	} catch (error) {
		if (error instanceof ShellParseError) {
			return [];
		}
		throw error;
	}
	const runs: RunKind[] = [];
	const visit = (node: unknown, depth: number): void => {
		if (!node || typeof node !== 'object' || depth > 40) {
			return;
		}
		if (Array.isArray(node)) {
			node.forEach(item => visit(item, depth + 1));
			return;
		}
		const record = node as Record<string, unknown>;
		if (record.kind === 'simple') {
			const simple = record as unknown as Simple;
			const texts = simple.words.map(literalWord);
			const program = texts[0] ? texts[0].replace(/^.*\//, '') : undefined;
			const lang = program ? languageForProgram(program) : undefined;
			const args = texts.slice(1).filter((text): text is string => text !== undefined);
			if (lang && program && inlineFlag(lang, args) === undefined && (firstFileArg(args, [], []) === undefined || firstFileArg(args, [], []) === '-')) {
				for (const redirect of simple.redirects) {
					const code = redirect.op === '<<' || redirect.op === '<<-' ? redirect.body : redirect.op === '<<<' ? literalWord(redirect.target) : undefined;
					if (code) {
						runs.push({ kind: 'inline', lang, code, display: `${program} (stdin)`, cwd });
					}
				}
			}
		}
		for (const value of Object.values(record)) {
			visit(value, depth + 1);
		}
	};
	visit(script, 0);
	return runs;
}

function firstFileArg(args: string[], stop: string[], withValue: string[]): string | undefined {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (stop.includes(arg)) {
			return undefined;
		}
		if (withValue.includes(arg)) {
			i++;
			continue;
		}
		if (arg.startsWith('-') && arg !== '-') {
			continue;
		}
		return arg;
	}
	return undefined;
}

/** The inline program text of `python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`. Undefined when there is none. */
function inlineFlag(lang: ScanLang, args: string[]): string | undefined {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		const hit = lang === 'python' ? /^-[A-Za-z]*c$/.test(arg)
			: lang === 'node' ? /^(?:-e|-p|--eval|--print|-pe)$/.test(arg)
				: lang === 'php' ? arg === '-r'
					: /^-[A-Za-z]*[eE]$/.test(arg);
		if (hit) {
			return args[i + 1] ?? '';
		}
		if (!arg.startsWith('-')) {
			return undefined; // a script file comes first
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// Judging

const MUTATING_PROGRAMS = /(?:^|[\s;&|(])(?:sudo\s+)?(?:rm|rmdir|mv|cp|mkdir|touch|tee|chmod|chown|truncate|dd|ln|install|rsync|shred|unlink)\s/;

const FIX = 'Use a literal path inside the workspace, or tell the user and let them run it themselves.';

function offendingLine(code: string, what: string): string | undefined {
	const call = /(\w+)\(\)\s*$/.exec(what)?.[1] ?? what.split(/\s+/).pop();
	const lines = code.split('\n');
	const at = lines.findIndex(line => call && line.includes(call));
	return at < 0 ? undefined : `line ${at + 1}: ${lines[at]!.trim().slice(0, 120)}`;
}

export interface JudgeScriptInput {
	roots: readonly string[];
	lang: ScanLang | 'shell';
	code: string;
	/** Name shown in the reason. */
	name: string;
	/** Absolute script path, when it is a file. */
	scriptPath?: string;
	cwd: string;
	options?: BoundaryOptions;
}

/** A reason when the text of this script would write outside the workspace or cannot be shown safe. */
export function judgeScriptText(input: JudgeScriptInput): string | undefined {
	const { roots, lang, name, cwd } = input;
	const options = input.options ?? {};
	if (roots.length === 0) {
		return undefined;
	}
	const subject = `script ${name}`;
	if (lang === 'shell') {
		const text = stripHeredocBodies(input.code).replace(/^#!.*\n/, '');
		const reason = commandBoundaryReason(roots, text, options, cwd);
		return reason ? `Blocked: ${subject} was written in this session and runs a command that leaves the workspace. ${reason.replace(/^Blocked:\s*/, '')} ${FIX}` : undefined;
	}
	const tmp = os.tmpdir();
	const home = options.home ?? os.homedir();
	const fail = (what: string, detail: string): never => {
		const line = offendingLine(input.code, what);
		throw new ScanBlock(`Blocked: ${subject} was written in this session and ${detail} (${what}${line ? `, ${line}` : ''}). Workspace folders: ${roots.join(', ')}. ${FIX}`);
	};
	const host: ScanHost = {
		cwd,
		scriptPath: input.scriptPath,
		home,
		tmp,
		checkWrite(value: ScanValue, what: string): void {
			if (!value.exact && value.text === '') {
				fail(what, 'writes to a path this check cannot work out');
			}
			const raw = value.text.replace(/^~(?=\/|$)/, home);
			const resolved = path.resolve(cwd, raw);
			if (!value.exact) {
				// Only the beginning is known. Allow it when that beginning is a folder inside the workspace.
				if (raw.endsWith('/') && !raw.includes('..') && isInsideRoots(roots, resolved)) {
					return;
				}
				fail(what, `writes to a path built at run time (starts with ${JSON.stringify(value.text)})`);
			}
			if (!isInsideRoots(roots, resolved) && !isAllowedOutside(resolved, options)) {
				fail(what, `writes outside the workspace (${value.text})`);
			}
		},
		checkShell(command: string, what: string): void {
			const dynamic = command.includes(DYNAMIC_PLACEHOLDER);
			if (dynamic && MUTATING_PROGRAMS.test(`${command} `)) {
				fail(what, `runs a file-changing shell command on a path built at run time (${command.replace(DYNAMIC_PLACEHOLDER, '<dynamic>').slice(0, 80)})`);
			}
			const reason = commandBoundaryReason(roots, command, options, cwd);
			if (reason) {
				fail(what, `runs a shell command that leaves the workspace (${reason.replace(/^Blocked:\s*/, '').slice(0, 160)})`);
			}
		},
	};
	try {
		scanProgram(lang, input.code, host);
	} catch (error) {
		if (error instanceof ScanBlock) {
			return error.message.startsWith('Blocked:') ? error.message : `Blocked: ${subject} cannot be checked: ${error.message}. ${FIX}`;
		}
		throw error;
	}
	return undefined;
}

function isAllowedOutside(resolved: string, options: BoundaryOptions): boolean {
	return ['/dev', ...(options.allowedOutside ?? [])].some(prefix => {
		const rel = path.relative(prefix, resolved);
		return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
	});
}

export interface ScriptRunDeps {
	ledger: ScriptLedger;
	options?: BoundaryOptions;
	/** Defaults to the real file system, limited to `MAX_SCRIPT_BYTES`. */
	readFile?: (file: string) => string | undefined;
	enabled?: boolean;
}

function readSmallFile(file: string): string | undefined {
	try {
		const stats = statSync(file);
		if (!stats.isFile() || stats.size > MAX_SCRIPT_BYTES) {
			return undefined;
		}
		return readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

/**
 * Judges every script a terminal command runs, when the model wrote that script this session (the ledger,
 * or a heredoc/redirect in this same command). Other scripts are not read. Returns a reason or undefined.
 * `cwd` is the directory the terminal command starts in.
 */
export function scriptRunBoundaryReason(roots: readonly string[], command: string, cwd: string, deps: ScriptRunDeps): string | undefined {
	if (deps.enabled === false || roots.length === 0) {
		return undefined;
	}
	const read = deps.readFile ?? readSmallFile;
	const pending = new Map<string, LedgerEntry>();
	for (const write of terminalWrites(command, cwd)) {
		const previous = pending.get(write.file) ?? deps.ledger.get(write.file);
		pending.set(write.file, { text: write.append && previous ? `${previous.text}\n${write.text}` : write.text, partial: false });
	}
	for (const run of [...detectScriptRuns(command, cwd), ...stdinProgramRuns(command, cwd)]) {
		if (run.kind === 'inline') {
			const reason = judgeScriptText({ roots, lang: run.lang, code: run.code, name: run.display, cwd: run.cwd, options: deps.options });
			if (reason) {
				return reason;
			}
			continue;
		}
		const entry = pending.get(run.file) ?? deps.ledger.get(run.file);
		if (!entry) {
			continue; // not written by the model: run without a scan
		}
		let text = entry.text;
		if (entry.partial && !pending.has(run.file) && isInsideRoots(roots, run.file)) {
			text = read(run.file) ?? text;
		}
		const lang = run.lang ?? languageForFile(run.file, text.split('\n', 1)[0]!);
		if (!lang) {
			continue;
		}
		const reason = judgeScriptText({
			roots, lang, code: text, name: path.relative(run.cwd, run.file) || run.display, scriptPath: run.file, cwd: run.cwd, options: deps.options,
		});
		if (reason) {
			return reason;
		}
	}
	return undefined;
}
