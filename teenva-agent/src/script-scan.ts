import path from 'node:path';

/**
 * A static scan of a script written in a language other than shell (Python, Node, Ruby, Perl, PHP).
 * It finds calls that write, delete, move, or create files, works out the target path when it is a literal
 * or a simple expression of literals, and hands every target to the host to judge. It also hands shell
 * commands run by the script (`os.system`, `subprocess.run`, `child_process.execSync`, ...) to the host.
 *
 * This is a conservative text scan, not an interpreter. A target it cannot work out is reported as not
 * exact, and the host decides (the workspace guard blocks it). Code that builds a path in a way this scan
 * does not follow (a helper function, a loop variable, data read from a file) is reported the same way.
 */

export type ScanLang = 'python' | 'node' | 'ruby' | 'perl' | 'php';

/** `exact` false means `text` is only the known beginning of the value (possibly empty). */
export interface ScanValue {
	text: string;
	exact: boolean;
}

export interface ScanHost {
	cwd: string;
	scriptPath?: string;
	home: string;
	tmp: string;
	/** Throws when this target must not be written. */
	checkWrite(value: ScanValue, what: string): void;
	/** Throws when this shell command must not run. `command` may end with an unresolvable placeholder. */
	checkShell(command: string, what: string): void;
}

export const DYNAMIC_PLACEHOLDER = '${__TEENVA_DYNAMIC__}';

const UNKNOWN: ScanValue = { text: '', exact: false };
const MAX_CALLS = 400;

export function languageForProgram(program: string): ScanLang | undefined {
	const name = program.replace(/^.*\//, '');
	if (/^(python[0-9.]*|py|pypy[0-9]*)$/.test(name)) {
		return 'python';
	}
	if (/^(node|nodejs|deno|bun|tsx|ts-node|ts-node-esm|esno|vite-node)$/.test(name)) {
		return 'node';
	}
	if (/^ruby[0-9.]*$/.test(name)) {
		return 'ruby';
	}
	if (/^perl[0-9.]*$/.test(name)) {
		return 'perl';
	}
	if (/^php[0-9.]*$/.test(name)) {
		return 'php';
	}
	return undefined;
}

export function languageForFile(file: string, firstLine: string): ScanLang | 'shell' | undefined {
	const shebang = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?)?(\S+)/.exec(firstLine);
	if (shebang) {
		const name = shebang[1]!.replace(/^.*\//, '');
		if (/^(ba|z|da|k|a)?sh$/.test(name)) {
			return 'shell';
		}
		const lang = languageForProgram(name);
		if (lang) {
			return lang;
		}
	}
	const ext = path.extname(file).toLowerCase();
	switch (ext) {
		case '.sh': case '.bash': case '.zsh': return 'shell';
		case '.py': case '.pyw': return 'python';
		case '.js': case '.mjs': case '.cjs': case '.ts': case '.mts': case '.cts': case '.jsx': case '.tsx': return 'node';
		case '.rb': return 'ruby';
		case '.pl': case '.pm': return 'perl';
		case '.php': return 'php';
		default: return undefined;
	}
}

// ---------------------------------------------------------------------------------------------
// Call rules

interface CallRule {
	/** Regex source for the function name, without the opening parenthesis. */
	name: string;
	/** Indexes of arguments that are written paths. */
	targets?: number[];
	/** Every argument from this index on is a target. */
	from?: number;
	/** Argument index of an open mode. The call writes only when the mode does. */
	mode?: number;
	/** Keyword names for the first target and the mode. */
	kw?: { target?: string; mode?: string };
	shell?: boolean;
	/** The first argument is a program and the second its argument list. */
	argv?: boolean;
}

const PY_RULES: CallRule[] = [
	{ name: 'os\\.(?:remove|unlink|rmdir|removedirs|mkdir|makedirs|chmod|chown|lchown|truncate|utime|mkfifo|mknod|chflags)', targets: [0], kw: { target: 'path' } },
	{ name: 'os\\.(?:rename|renames|replace)', targets: [0, 1] },
	{ name: 'os\\.(?:symlink|link)', targets: [1] },
	{ name: 'shutil\\.(?:rmtree|chown)', targets: [0], kw: { target: 'path' } },
	{ name: 'shutil\\.(?:copy|copy2|copyfile|copytree|copymode|copystat)', targets: [1], kw: { target: 'dst' } },
	{ name: 'shutil\\.move', targets: [0, 1] },
	{ name: 'shutil\\.(?:make_archive)', targets: [0] },
	{ name: 'shutil\\.unpack_archive', targets: [2] },
	{ name: '(?<![\\w.])open', targets: [0], mode: 1, kw: { target: 'file', mode: 'mode' } },
	{ name: '(?:io|codecs|gzip|bz2|lzma|tarfile)\\.open', targets: [0], mode: 1, kw: { target: 'name', mode: 'mode' } },
	{ name: '(?:zipfile\\.)?ZipFile', targets: [0], mode: 1, kw: { target: 'file', mode: 'mode' } },
	{ name: 'os\\.(?:system|popen)', shell: true },
	{ name: 'subprocess\\.(?:run|call|Popen|check_call|check_output|getoutput|getstatusoutput)', shell: true },
	{ name: '(?<![\\w.])(?:check_output|check_call)', shell: true },
];

const JS_FS_NAMES = 'writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|mkdir|mkdirSync|truncate|truncateSync|chmod|chmodSync|chown|chownSync|lchown|lchownSync|utimes|utimesSync|createWriteStream|mkdtemp|mkdtempSync|ensureDir|ensureDirSync|ensureFile|ensureFileSync|outputFile|outputFileSync|outputJson|outputJsonSync|writeJson|writeJsonSync|writeJSON|writeJSONSync|remove|removeSync|emptyDir|emptyDirSync|mkdirs|mkdirsSync|mkdirp|mkdirpSync';
const JS_FS_BARE = 'writeFile|appendFile|createWriteStream|ensureDir|ensureFile|outputFile|outputJson|writeJson|emptyDir';
/** The Sync names are specific to fs, so they count with any receiver: `require('fs').writeFileSync(...)`. */
const JS_FS_SYNC = JS_FS_NAMES.split('|').filter(name => name.endsWith('Sync')).join('|');
const JS_QUAL = '(?:\\b(?:fs|fse|fsp|fsExtra|fsPromises|promises|fs\\.promises|fs-extra|rimraf|shell|shx)\\.)';
const NODE_RULES: CallRule[] = [
	{ name: `${JS_QUAL}(?:${JS_FS_NAMES})`, targets: [0] },
	{ name: `${JS_QUAL}(?:renameSync|rename|moveSync|move)`, targets: [0, 1] },
	{ name: `${JS_QUAL}(?:copyFileSync|copyFile|cpSync|cp|copySync|copy)`, targets: [1] },
	{ name: `${JS_QUAL}(?:symlinkSync|symlink|linkSync|link|ensureSymlinkSync|ensureSymlink|ensureLink)`, targets: [1] },
	{ name: `${JS_QUAL}(?:openSync|open)`, targets: [0], mode: 1 },
	{ name: `(?<![\\w$.])(?:${JS_FS_BARE})`, targets: [0] },
	{ name: `(?:${JS_FS_SYNC})`, targets: [0] },
	{ name: '(?:renameSync|moveSync)', targets: [0, 1] },
	{ name: '(?:copyFileSync|cpSync|copySync)', targets: [1] },
	{ name: '(?:symlinkSync|linkSync)', targets: [1] },
	{ name: 'require\\(\\s*[\'"](?:node:)?(?:fs|fs-extra|fs/promises)[\'"]\\s*\\)\\.(?:writeFile|appendFile|rm|unlink|rmdir|mkdir|truncate|chmod|chown|createWriteStream|mkdtemp|remove|ensureDir|ensureFile|outputFile|emptyDir)', targets: [0] },
	{ name: '\\bDeno\\.(?:writeTextFileSync|writeTextFile|writeFileSync|writeFile|removeSync|remove|mkdirSync|mkdir|truncateSync|truncate|chmodSync|chmod|makeTempDirSync|makeTempDir|makeTempFileSync|makeTempFile)', targets: [0] },
	{ name: '\\bDeno\\.(?:renameSync|rename)', targets: [0, 1] },
	{ name: '\\bDeno\\.(?:copyFileSync|copyFile|symlinkSync|symlink)', targets: [1] },
	{ name: '\\bBun\\.write', targets: [0] },
	{ name: '(?:\\b(?:child_process|childProcess|cp|proc)\\.)(?:exec|execSync)', shell: true },
	{ name: '(?:\\b(?:child_process|childProcess|cp|proc)\\.)(?:spawn|spawnSync|execFile|execFileSync)', shell: true, argv: true },
	{ name: 'require\\(\\s*[\'"](?:node:)?child_process[\'"]\\s*\\)\\.(?:exec|execSync)', shell: true },
	{ name: 'require\\(\\s*[\'"](?:node:)?child_process[\'"]\\s*\\)\\.(?:spawn|spawnSync|execFile|execFileSync)', shell: true, argv: true },
	{ name: '(?<![\\w$.])(?:execSync)', shell: true },
	{ name: '(?<![\\w$.])(?:spawnSync|execFileSync)', shell: true, argv: true },
	{ name: '\\bBun\\.(?:spawn|spawnSync)', shell: true, argv: true },
];

const RUBY_RULES: CallRule[] = [
	{ name: 'File\\.(?:write|binwrite|delete|unlink|chmod|chown|truncate|mkfifo|lchmod|lchown)', targets: [0] },
	{ name: 'File\\.(?:rename)', targets: [0, 1] },
	{ name: 'File\\.(?:symlink|link)', targets: [1] },
	{ name: 'IO\\.(?:write|binwrite)', targets: [0] },
	{ name: '(?:File|IO)\\.(?:open|new)', targets: [0], mode: 1 },
	{ name: 'Dir\\.(?:mkdir|rmdir|delete|unlink)', targets: [0] },
	{ name: 'FileUtils\\.(?:rm|rm_f|rm_r|rm_rf|rmtree|remove_dir|remove_entry|remove_entry_secure|remove_file|remove|mkdir|mkdir_p|makedirs|mkpath|touch|chmod|chmod_R|chown|chown_R)', targets: [0], from: 0 },
	{ name: 'FileUtils\\.(?:mv|move)', targets: [0, 1] },
	{ name: 'FileUtils\\.(?:cp|cp_r|copy|copy_file|copy_entry|install|ln|ln_s|ln_sf|link|symlink)', targets: [1] },
	{ name: '(?:Kernel\\.)?(?:system|exec|spawn)', shell: true },
	{ name: '(?:Open3\\.\\w+|IO\\.popen)', shell: true },
];

const PERL_RULES: CallRule[] = [
	{ name: '(?<![\\w$>])(?:unlink|rmdir|mkdir|truncate|utime|chmod|chown)', targets: [0], from: 0 },
	{ name: '(?<![\\w$>])rename', targets: [0, 1] },
	{ name: '(?<![\\w$>])(?:symlink|link)', targets: [1] },
	{ name: '(?:File::Path::)?(?:rmtree|remove_tree|make_path|mkpath)', targets: [0], from: 0 },
	{ name: '(?:File::Copy::)?(?:copy|cp)', targets: [1] },
	{ name: '(?:File::Copy::)?(?:move|mv)', targets: [0, 1] },
	{ name: '(?<![\\w$>])(?:system|exec)', shell: true },
];

const PHP_RULES: CallRule[] = [
	{ name: '(?<![\\w$>])(?:file_put_contents|unlink|rmdir|mkdir|touch|chmod|chown|tempnam)', targets: [0] },
	{ name: '(?<![\\w$>])(?:rename|move_uploaded_file)', targets: [0, 1] },
	{ name: '(?<![\\w$>])(?:copy|symlink|link)', targets: [1] },
	{ name: '(?<![\\w$>])fopen', targets: [0], mode: 1 },
	{ name: '(?<![\\w$>])(?:system|exec|shell_exec|passthru|popen|proc_open)', shell: true },
];

const RULES: Record<ScanLang, CallRule[]> = { python: PY_RULES, node: NODE_RULES, ruby: RUBY_RULES, perl: PERL_RULES, php: PHP_RULES };

const PY_PATH_METHODS = 'write_text|write_bytes|mkdir|unlink|rmdir|touch|symlink_to|hardlink_to|chmod|rename';

// ---------------------------------------------------------------------------------------------
// Entry point

export function scanProgram(lang: ScanLang, code: string, host: ScanHost): void {
	if (code.length > 400_000) {
		throw new ScanBlock('the script is too large to check');
	}
	const text = stripComments(code, lang);
	const evaluator = new Evaluator(lang, text, host);
	let calls = 0;
	const rules = RULES[lang];
	for (const rule of rules) {
		const re = new RegExp(`(?<![\\w$])(?:${rule.name})\\s*(?=\\()`, 'g');
		for (let m = re.exec(text); m; m = re.exec(text)) {
			if (++calls > MAX_CALLS) {
				throw new ScanBlock('the script makes too many file calls to check');
			}
			if (insideString(text, m.index)) {
				continue;
			}
			const open = m.index + m[0].length;
			const call = takeArgs(text, open);
			if (!call) {
				continue;
			}
			const name = m[0].replace(/\s*$/, '');
			judgeCall(lang, rule, name, call.args, evaluator, host);
		}
		if (lang === 'ruby' || lang === 'perl') {
			const re2 = new RegExp(`(?<![\\w$])(?:${rule.name})[ \\t]+(?=[^\\s=(;])`, 'g');
			for (let m = re2.exec(text); m; m = re2.exec(text)) {
				if (++calls > MAX_CALLS) {
					throw new ScanBlock('the script makes too many file calls to check');
				}
				if (insideString(text, m.index)) {
					continue;
				}
				const start = m.index + m[0].length;
				const call = takeBareArgs(text, start);
				judgeCall(lang, rule, m[0].trim(), call, evaluator, host);
			}
		}
	}
	if (lang === 'python') {
		const re = new RegExp(`\\.(${PY_PATH_METHODS})\\s*(?=\\()`, 'g');
		for (let m = re.exec(text); m; m = re.exec(text)) {
			if (++calls > MAX_CALLS) {
				throw new ScanBlock('the script makes too many file calls to check');
			}
			if (insideString(text, m.index)) {
				continue;
			}
			const receiver = receiverBefore(text, m.index);
			if (!receiver || /^(?:self|cls|os|shutil|sys|subprocess)$/.test(receiver.trim())) {
				continue;
			}
			const call = takeArgs(text, m.index + m[0].length);
			const method = m[1]!;
			host.checkWrite(evaluator.eval(receiver), `python ${method}()`);
			if (method === 'rename' && call && call.args[0]) {
				host.checkWrite(evaluator.eval(call.args[0]), 'python rename()');
			}
		}
	}
	if (lang === 'perl') {
		scanPerlOpen(text, evaluator, host);
	}
}

export class ScanBlock extends Error { }

function judgeCall(lang: ScanLang, rule: CallRule, name: string, args: string[], evaluator: Evaluator, host: ScanHost): void {
	const label = `${lang} ${name.replace(/\\/g, '')}()`;
	if (rule.shell) {
		const first = args[0];
		if (!first) {
			return;
		}
		const second = args[1];
		let command: string | undefined;
		const trimmed = first.trim();
		if (trimmed.startsWith('[') || trimmed.startsWith('(')) {
			command = argvCommand(trimmed, evaluator);
		} else if (rule.argv && second && second.trim().startsWith('[')) {
			command = [shellWord(evaluator.eval(first)), argvCommand(second.trim(), evaluator)].join(' ');
		} else {
			const value = evaluator.eval(first);
			if (!value.exact && value.text === '') {
				return; // nothing is known about this command
			}
			command = value.text + (value.exact ? '' : DYNAMIC_PLACEHOLDER);
		}
		if (command) {
			host.checkShell(command, label);
		}
		return;
	}
	if (rule.mode !== undefined) {
		const modeArg = keywordOrPositional(args, rule.mode, rule.kw?.mode);
		if (modeArg !== undefined) {
			const mode = evaluator.eval(modeArg);
			if (mode.exact && !/[wax+>]/.test(mode.text)) {
				return;
			}
		} else {
			return; // default mode reads
		}
	}
	const targets = rule.from !== undefined ? args.map((_, i) => i).filter(i => i >= rule.from!) : (rule.targets ?? []);
	for (const index of targets) {
		const arg = keywordOrPositional(args, index, index === (rule.targets?.[0] ?? 0) ? rule.kw?.target : undefined);
		if (arg === undefined) {
			continue;
		}
		if (rule.from !== undefined && /^\s*(?:-?\d+\b|0o?[0-7]+\b|\{|true\b|false\b|nil\b|null\b|None\b|True\b|False\b|:[A-Za-z_]|[A-Za-z_]\w*:(?!:))/.test(arg)) {
			continue;
		}
		host.checkWrite(evaluator.eval(arg), label);
	}
}

function keywordOrPositional(args: string[], index: number, keyword: string | undefined): string | undefined {
	const positional: string[] = [];
	let keyed: string | undefined;
	for (const arg of args) {
		const kw = /^\s*([A-Za-z_]\w*)\s*=(?!=)([\s\S]*)$/.exec(arg);
		if (kw) {
			if (keyword && kw[1] === keyword) {
				keyed = kw[2];
			}
			continue;
		}
		positional.push(arg);
	}
	return positional[index] ?? keyed;
}

function argvCommand(list: string, evaluator: Evaluator): string | undefined {
	const inner = list.slice(1, list.lastIndexOf(list.startsWith('[') ? ']' : ')'));
	const elements = splitTopLevel(inner);
	if (elements.length === 0 || elements.every(el => el.trim() === '')) {
		return undefined;
	}
	return elements.filter(el => el.trim() !== '').map(el => shellWord(evaluator.eval(el))).join(' ');
}

export function shellWord(value: ScanValue): string {
	const quote = (s: string) => `'${s.replace(/'/g, '\'\\\'\'')}'`;
	if (value.exact) {
		return quote(value.text);
	}
	return `${value.text ? quote(value.text) : ''}"${DYNAMIC_PLACEHOLDER}"`;
}

function scanPerlOpen(text: string, evaluator: Evaluator, host: ScanHost): void {
	const re = /(?<![\w$>])open\s*\(?\s*/g;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (insideString(text, m.index)) {
			continue;
		}
		const bare = m[0].includes('(');
		const call = bare ? takeArgs(text, m.index + m[0].indexOf('(')) : { args: takeBareArgs(text, m.index + m[0].length) };
		const args = call?.args ?? [];
		if (args.length >= 3) {
			const mode = evaluator.eval(args[1]!);
			if (!mode.exact || /[>+]/.test(mode.text)) {
				host.checkWrite(evaluator.eval(args[2]!), 'perl open()');
			}
		} else if (args.length === 2) {
			const spec = evaluator.eval(args[1]!);
			if (spec.exact) {
				const parsed = /^\s*(\+?[<>]{1,2})\s*(.*)$/s.exec(spec.text);
				if (parsed && /[>+]/.test(parsed[1]!)) {
					host.checkWrite({ text: parsed[2]!, exact: true }, 'perl open()');
				}
			} else if (/^\s*\+?>/.test(spec.text)) {
				host.checkWrite({ text: spec.text.replace(/^\s*\+?>{1,2}\s*/, ''), exact: false }, 'perl open()');
			}
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Text helpers

/** Removes line comments outside of single-line strings. */
function stripComments(code: string, lang: ScanLang): string {
	const lineComment = lang === 'node' || lang === 'php' ? ['//', '#'] : ['#'];
	let text = code;
	if (lang === 'node' || lang === 'php') {
		text = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
	}
	return text.split('\n').map(line => {
		if (line.startsWith('#!')) {
			return '';
		}
		let quote = '';
		for (let i = 0; i < line.length; i++) {
			const ch = line[i]!;
			if (quote) {
				if (ch === '\\') {
					i++;
				} else if (ch === quote) {
					quote = '';
				}
				continue;
			}
			if (ch === '"' || ch === '\'' || ch === '`') {
				quote = ch;
				continue;
			}
			for (const marker of lineComment) {
				if (line.startsWith(marker, i) && (i === 0 || /\s|[;,(]/.test(line[i - 1]!)) && !(marker === '//' && line[i - 1] === ':')) {
					if (marker === '#' && lang === 'node') {
						continue;
					}
					return line.slice(0, i);
				}
			}
		}
		return line;
	}).join('\n');
}

/** True when `index` sits inside a quoted string on its own line. */
function insideString(text: string, index: number): boolean {
	const lineStart = text.lastIndexOf('\n', index - 1) + 1;
	let quote = '';
	for (let i = lineStart; i < index; i++) {
		const ch = text[i]!;
		if (quote) {
			if (ch === '\\') {
				i++;
			} else if (ch === quote) {
				quote = '';
			}
		} else if (ch === '"' || ch === '\'' || ch === '`') {
			quote = ch;
		}
	}
	return quote !== '';
}

/** Arguments of the call whose `(` is at `open`. */
function takeArgs(text: string, open: number): { args: string[]; end: number } | undefined {
	if (text[open] !== '(') {
		return undefined;
	}
	const end = matchClose(text, open);
	if (end < 0) {
		return undefined;
	}
	return { args: splitTopLevel(text.slice(open + 1, end)), end };
}

/** Arguments of a call written without parentheses, up to the end of the statement. */
function takeBareArgs(text: string, start: number): string[] {
	let i = start;
	let depth = 0;
	let quote = '';
	for (; i < text.length; i++) {
		const ch = text[i]!;
		if (quote) {
			if (ch === '\\') {
				i++;
			} else if (ch === quote) {
				quote = '';
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if ('([{'.includes(ch)) {
			depth++;
		} else if (')]}'.includes(ch)) {
			if (depth === 0) {
				break;
			}
			depth--;
		} else if (depth === 0 && (ch === ';' || ch === '\n')) {
			break;
		}
	}
	const raw = text.slice(start, i).replace(/\s+(?:if|unless|or|and|do|for|foreach|while)\b[\s\S]*$/, '');
	return splitTopLevel(raw);
}

function matchClose(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '"' || ch === '\'' || ch === '`') {
			i = skipString(text, i);
			if (i < 0) {
				return -1;
			}
			continue;
		}
		if (ch === '(' || ch === '[' || ch === '{') {
			depth++;
		} else if (ch === ')' || ch === ']' || ch === '}') {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

/** Index of the closing quote of the string that starts at `start`, or -1. Handles triple quotes and `${}` in templates. */
function skipString(text: string, start: number): number {
	const quote = text[start]!;
	const triple = text.startsWith(quote.repeat(3), start) && quote !== '`';
	let i = start + (triple ? 3 : 1);
	while (i < text.length) {
		const ch = text[i]!;
		if (ch === '\\') {
			i += 2;
			continue;
		}
		if (quote === '`' && ch === '$' && text[i + 1] === '{') {
			const end = matchClose(text, i + 1);
			if (end < 0) {
				return -1;
			}
			i = end + 1;
			continue;
		}
		if (triple ? text.startsWith(quote.repeat(3), i) : ch === quote) {
			return i + (triple ? 2 : 0);
		}
		if (!triple && ch === '\n' && quote !== '`') {
			return i; // unterminated on this line; stop here
		}
		i++;
	}
	return -1;
}

function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let current = '';
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '"' || ch === '\'' || ch === '`') {
			const end = skipString(text, i);
			if (end < 0) {
				current += text.slice(i);
				break;
			}
			current += text.slice(i, end + 1);
			i = end;
			continue;
		}
		if ('([{'.includes(ch)) {
			depth++;
		} else if (')]}'.includes(ch)) {
			depth--;
		} else if (ch === ',' && depth === 0) {
			parts.push(current);
			current = '';
			continue;
		}
		current += ch;
	}
	if (current.trim() !== '' || parts.length > 0) {
		parts.push(current);
	}
	return parts;
}

/** The expression that ends right before `dotIndex` (the `.` of a method call). */
function receiverBefore(text: string, dotIndex: number): string | undefined {
	let i = dotIndex - 1;
	while (i >= 0) {
		const ch = text[i]!;
		if (ch === ')' || ch === ']' || ch === '}') {
			const open = matchOpenBackwards(text, i);
			if (open < 0) {
				return undefined;
			}
			i = open - 1;
			continue;
		}
		if (ch === '"' || ch === '\'') {
			const open = text.lastIndexOf(ch, i - 1);
			if (open < 0) {
				return undefined;
			}
			i = open - 1;
			continue;
		}
		if (/[\w.$]/.test(ch)) {
			i--;
			continue;
		}
		break;
	}
	const receiver = text.slice(i + 1, dotIndex).trim();
	return receiver || undefined;
}

function matchOpenBackwards(text: string, close: number): number {
	let depth = 0;
	for (let i = close; i >= 0; i--) {
		const ch = text[i]!;
		if (')]}'.includes(ch)) {
			depth++;
		} else if ('([{'.includes(ch)) {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

// ---------------------------------------------------------------------------------------------
// Expression evaluation

class Evaluator {
	private readonly lang: ScanLang;
	private readonly host: ScanHost;
	private readonly defs = new Map<string, string[]>();
	private readonly cache = new Map<string, ScanValue>();
	private readonly visiting = new Set<string>();
	private depth = 0;

	constructor(lang: ScanLang, code: string, host: ScanHost) {
		this.lang = lang;
		this.host = host;
		this.collect(code);
	}

	private collect(code: string): void {
		const statements = splitStatements(code);
		for (const raw of statements) {
			const line = raw.trim();
			let m: RegExpExecArray | null;
			if (this.lang === 'node') {
				m = /^(?:(?:export\s+)?(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>\[\]|. ]+)?\s*(=|\+=)(?!=)\s*([\s\S]+?)\s*;?$/.exec(line);
			} else if (this.lang === 'python') {
				m = /^([A-Za-z_]\w*)\s*(?::\s*[\w\[\], .|]+)?\s*(=|\+=)(?!=)\s*([\s\S]+?)\s*$/.exec(line);
			} else {
				m = /^(?:my\s+|our\s+|local\s+)?[$@]?([A-Za-z_]\w*)\s*(=|\.=|\+=)(?![=~])\s*([\s\S]+?)\s*;?$/.exec(line);
			}
			if (!m) {
				continue;
			}
			const list = this.defs.get(m[1]!) ?? [];
			list.push(m[2] === '=' ? m[3]! : '\u0000unknown');
			this.defs.set(m[1]!, list);
		}
	}

	eval(expression: string): ScanValue {
		const key = expression;
		const hit = this.cache.get(key);
		if (hit) {
			return hit;
		}
		if (this.depth > 8) {
			return UNKNOWN;
		}
		this.depth++;
		let value: ScanValue;
		try {
			const normalized = expression.replace(/require\(\s*['"](?:node:)?(path|os|fs)['"]\s*\)/g, '$1');
			value = new ExprParser(normalized, this.lang, this.host, name => this.lookup(name)).parse();
		} catch {
			value = UNKNOWN;
		} finally {
			this.depth--;
		}
		this.cache.set(key, value);
		return value;
	}

	private lookup(name: string): ScanValue {
		const defs = this.defs.get(name);
		if (!defs || this.visiting.has(name)) {
			return UNKNOWN;
		}
		this.visiting.add(name);
		try {
			const values = defs.map(def => def === '\u0000unknown' ? UNKNOWN : this.eval(def));
			const first = values[0]!;
			if (values.every(v => v.exact === first.exact && v.text === first.text)) {
				return first;
			}
			return UNKNOWN;
		} finally {
			this.visiting.delete(name);
		}
	}
}

function splitStatements(code: string): string[] {
	const out: string[] = [];
	let current = '';
	let depth = 0;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i]!;
		if (ch === '"' || ch === '\'' || ch === '`') {
			const end = skipString(code, i);
			if (end < 0) {
				current += code.slice(i);
				break;
			}
			current += code.slice(i, end + 1);
			i = end;
			continue;
		}
		if ('([{'.includes(ch)) {
			depth++;
		} else if (')]}'.includes(ch)) {
			depth = Math.max(0, depth - 1);
		}
		if (depth === 0 && (ch === '\n' || ch === ';')) {
			out.push(current);
			current = '';
			continue;
		}
		current += ch;
	}
	out.push(current);
	return out;
}

type Lookup = (name: string) => ScanValue;

const IDENTITY_METHODS = new Set(['toString', 'as_posix', '__str__', 'expanduser', 'resolve', 'absolute', 'strip', 'rstrip', 'lstrip', 'trim', 'to_s', 'to_str', 'to_path', 'toLowerCase', 'lower', 'fspath']);

class ExprParser {
	private pos = 0;
	private readonly src: string;
	private readonly lang: ScanLang;
	private readonly host: ScanHost;
	private readonly lookup: Lookup;

	constructor(src: string, lang: ScanLang, host: ScanHost, lookup: Lookup) {
		this.src = src;
		this.lang = lang;
		this.host = host;
		this.lookup = lookup;
	}

	parse(): ScanValue {
		const value = this.expr();
		this.skip();
		if (this.pos < this.src.length) {
			return { text: value.text, exact: false };
		}
		return value;
	}

	private skip(): void {
		while (this.pos < this.src.length && /\s/.test(this.src[this.pos]!)) {
			this.pos++;
		}
	}

	private peek(): string {
		this.skip();
		return this.src[this.pos] ?? '';
	}

	private expr(): ScanValue {
		let left = this.term();
		for (; ;) {
			const op = this.peek();
			const isPhpDot = op === '.' && (this.lang === 'php' || this.lang === 'perl');
			if (op === '+' && this.src[this.pos + 1] !== '=') {
				this.pos++;
				left = concat(left, this.term());
			} else if (isPhpDot) {
				this.pos++;
				left = concat(left, this.term());
			} else if (op === '/' && this.lang === 'python') {
				this.pos++;
				left = joinPath(left, this.term());
			} else if (op === '%' && this.lang === 'python') {
				this.pos++;
				this.term();
				left = { text: cutPlaceholder(left.text), exact: false };
			} else if (op === '|' || op === '*' || op === '-' || op === '?' || op === ':' || op === '<' || op === '>') {
				// Anything we do not follow.
				return { text: left.exact ? left.text : left.text, exact: false };
			} else if ((op === '"' || op === '\'') && this.lang === 'python') {
				left = concat(left, this.term()); // adjacent string literals
			} else {
				return left;
			}
		}
	}

	private term(): ScanValue {
		let value = this.primary();
		for (; ;) {
			const ch = this.src[this.pos];
			if (ch === '[') {
				const end = matchClose(this.src, this.pos);
				if (end < 0) {
					return UNKNOWN;
				}
				const key = this.src.slice(this.pos + 1, end);
				const base = this.lastIdent;
				this.pos = end + 1;
				if (base === 'os.environ' || base === 'process.env' || base === 'ENV') {
					value = this.env(new ExprParser(key, this.lang, this.host, this.lookup).parse());
				} else {
					value = UNKNOWN;
				}
				this.lastIdent = '';
				continue;
			}
			if (ch === '.' && /[A-Za-z_]/.test(this.src[this.pos + 1] ?? '') && !(this.lang === 'php' || this.lang === 'perl')) {
				const m = /^\.([A-Za-z_]\w*)/.exec(this.src.slice(this.pos))!;
				const name = m[1]!;
				this.pos += m[0].length;
				if (this.src[this.pos] === '(') {
					const end = matchClose(this.src, this.pos);
					if (end < 0) {
						return UNKNOWN;
					}
					const args = splitTopLevel(this.src.slice(this.pos + 1, end));
					this.pos = end + 1;
					if (IDENTITY_METHODS.has(name)) {
						continue;
					}
					if (name === 'format' || name === 'join') {
						value = { text: cutPlaceholder(value.text), exact: false };
					} else if (name === 'replace' || name === 'with' || name === 'joinpath') {
						value = name === 'joinpath' ? args.reduce<ScanValue>((acc, arg) => joinPath(acc, new ExprParser(arg, this.lang, this.host, this.lookup).parse()), value) : UNKNOWN;
					} else {
						value = UNKNOWN;
					}
				} else if (name === 'parent') {
					value = value.exact ? { text: path.posix.dirname(value.text), exact: true } : UNKNOWN;
				} else if (name === 'name') {
					value = value.exact ? { text: path.posix.basename(value.text), exact: true } : UNKNOWN;
				} else {
					value = UNKNOWN;
				}
				continue;
			}
			return value;
		}
	}

	private lastIdent = '';

	private primary(): ScanValue {
		this.lastIdent = '';
		this.skip();
		const ch = this.src[this.pos];
		if (ch === undefined) {
			return UNKNOWN;
		}
		if (ch === '(') {
			const end = matchClose(this.src, this.pos);
			if (end < 0) {
				return UNKNOWN;
			}
			const inner = this.src.slice(this.pos + 1, end);
			this.pos = end + 1;
			const parts = splitTopLevel(inner);
			return new ExprParser(parts[0] ?? '', this.lang, this.host, this.lookup).parse();
		}
		if (ch === '[' || ch === '{') {
			const end = matchClose(this.src, this.pos);
			this.pos = end < 0 ? this.src.length : end + 1;
			return UNKNOWN;
		}
		const str = this.tryString();
		if (str) {
			return str;
		}
		if (/[0-9]/.test(ch)) {
			const m = /^[0-9][\w.]*/.exec(this.src.slice(this.pos))!;
			this.pos += m[0].length;
			return { text: m[0], exact: true };
		}
		const identPattern = this.lang === 'php' || this.lang === 'perl'
			? /^[$@%]?[A-Za-z_]\w*(?:::\w+)*/
			: /^[$@]?[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*/;
		const ident = identPattern.exec(this.src.slice(this.pos));
		if (ident) {
			const name = ident[0].replace(/^[$@%](?=[A-Za-z_])/, '');
			const sigil = ident[0] !== name;
			this.pos += ident[0].length;
			if (this.src[this.pos] === '(' && !sigil) {
				const end = matchClose(this.src, this.pos);
				if (end < 0) {
					return UNKNOWN;
				}
				const args = splitTopLevel(this.src.slice(this.pos + 1, end));
				this.pos = end + 1;
				return this.call(name, args);
			}
			this.lastIdent = name;
			return this.identifier(name);
		}
		this.pos = this.src.length;
		return UNKNOWN;
	}

	private identifier(name: string): ScanValue {
		const cwd = this.host.cwd;
		const dir = this.host.scriptPath ? path.posix.dirname(this.host.scriptPath) : undefined;
		switch (name) {
			case '__file__': case '__filename': case '__FILE__': case '$0': case '0':
				return this.host.scriptPath ? { text: this.host.scriptPath, exact: true } : UNKNOWN;
			case '__dirname': case '__dir__': case '__DIR__':
				return dir ? { text: dir, exact: true } : { text: cwd, exact: true };
			case 'import.meta.url': case 'import.meta.filename':
				return this.host.scriptPath ? { text: this.host.scriptPath, exact: true } : UNKNOWN;
			case 'import.meta.dirname':
				return dir ? { text: dir, exact: true } : { text: cwd, exact: true };
			case 'True': case 'False': case 'None': case 'true': case 'false': case 'null': case 'undefined':
				return { text: name, exact: true };
			case 'os.sep': case 'path.sep': case 'File::SEPARATOR':
				return { text: '/', exact: true };
		}
		if (name.startsWith('process.env.')) {
			return this.env({ text: name.slice('process.env.'.length), exact: true });
		}
		if (name === 'process.env' || name === 'os.environ') {
			return UNKNOWN;
		}
		if (name.includes('.') && !this.lookup(name.split('.')[0]!).exact) {
			return UNKNOWN;
		}
		if (name.includes('.') || name.includes('::')) {
			return UNKNOWN;
		}
		return this.lookup(name);
	}

	private env(key: ScanValue): ScanValue {
		if (!key.exact) {
			return UNKNOWN;
		}
		switch (key.text) {
			case 'HOME': case 'USERPROFILE': return { text: this.host.home, exact: true };
			case 'TMPDIR': case 'TMP': case 'TEMP': return { text: this.host.tmp, exact: true };
			case 'PWD': return { text: this.host.cwd, exact: true };
			default: return UNKNOWN;
		}
	}

	private call(name: string, args: string[]): ScanValue {
		const sub = (index: number) => {
			const arg = args[index];
			return arg === undefined ? UNKNOWN : new ExprParser(arg, this.lang, this.host, this.lookup).parse();
		};
		const all = () => args.map((_, i) => sub(i));
		const last = name.split(/\.|::/).slice(-1)[0]!;
		const qualified = name;
		const cwd: ScanValue = { text: this.host.cwd, exact: true };
		switch (qualified) {
			case 'os.getcwd': case 'os.getcwdb': case 'process.cwd': case 'Path.cwd': case 'pathlib.Path.cwd': case 'Dir.pwd': case 'getcwd': case 'Deno.cwd':
				return cwd;
			case 'os.homedir': case 'Path.home': case 'pathlib.Path.home': case 'Dir.home': case 'os.userInfo': case 'homedir':
				return { text: this.host.home, exact: true };
			case 'os.tmpdir': case 'tempfile.gettempdir': case 'sys_get_temp_dir': case 'Dir.tmpdir': case 'tmpdir':
				return { text: this.host.tmp, exact: true };
			case 'tempfile.mkdtemp': case 'tempfile.mkstemp': case 'tempfile.TemporaryDirectory': case 'tempfile.NamedTemporaryFile': case 'Dir.mktmpdir': case 'fs.mkdtempSync': case 'tempnam':
				return { text: this.host.tmp + '/', exact: false };
			case 'os.getenv': case 'getenv': case 'os.environ.get': case 'ENV.fetch': case 'process.env.get': {
				const value = this.env(sub(0));
				return value.exact ? value : (args[1] ? sub(1) : UNKNOWN);
			}
		}
		switch (last) {
			case 'join': case 'joinpath': {
				if (name === 'join' && this.lang === 'python') {
					return UNKNOWN;
				}
				const parts = all();
				const node = name.includes('path') || name === 'join' || name === 'File.join' || name === 'Path.join';
				if (!node) {
					return UNKNOWN;
				}
				if (this.lang === 'node' && !/^(?:path\.posix\.|path\.)?join$/.test(name) && name !== 'join') {
					return UNKNOWN;
				}
				return parts.reduce<ScanValue>((acc, part, i) => i === 0 ? part : (this.lang === 'node' ? joinNode(acc, part) : joinPath(acc, part)), { text: '', exact: true });
			}
			case 'resolve': {
				if (!/^(?:path\.(?:posix\.)?)?resolve$/.test(name)) {
					return UNKNOWN;
				}
				let acc: ScanValue = cwd;
				for (const part of all()) {
					acc = joinPath(acc, part);
				}
				return acc.exact ? { text: path.posix.normalize(acc.text), exact: true } : acc;
			}
			case 'abspath': case 'realpath': case 'normpath': case 'expanduser': case 'expand_path': case 'absolute_path': case 'normalize': case 'fileURLToPath': case 'fspath': case 'str': case 'String': case 'Path': case 'PurePath': case 'PosixPath': case 'URL': case 'realpathSync': case 'toString': case 'strval': case 'to_s': {
				if (qualified === 'URL') {
					return UNKNOWN;
				}
				let value = sub(0);
				if (last === 'expand_path' && args[1]) {
					value = joinPath(sub(1), value);
				}
				if (value.exact && /^~(?:\/|$)/.test(value.text)) {
					value = { text: this.host.home + value.text.slice(1), exact: true };
				}
				if (last === 'Path' || last === 'PurePath' || last === 'PosixPath') {
					return args.length > 1 ? all().reduce<ScanValue>((acc, part, i) => i === 0 ? part : joinPath(acc, part), { text: '', exact: true }) : value;
				}
				if (value.exact && (last === 'abspath' || last === 'realpath' || last === 'expand_path' || last === 'absolute_path' || last === 'realpathSync')) {
					return { text: path.posix.resolve(this.host.cwd, value.text), exact: true };
				}
				return value;
			}
			case 'dirname': {
				const value = sub(0);
				return value.exact ? { text: path.posix.dirname(value.text), exact: true } : UNKNOWN;
			}
			case 'basename': {
				const value = sub(0);
				return value.exact ? { text: path.posix.basename(value.text), exact: true } : UNKNOWN;
			}
		}
		return UNKNOWN;
	}

	private tryString(): ScanValue | undefined {
		const rest = this.src.slice(this.pos);
		const m = /^([rRbBuUfF]{0,2})("""|'''|"|'|`)/.exec(rest);
		if (!m) {
			if (this.lang === 'ruby' && rest.startsWith('%w')) {
				return undefined;
			}
			return undefined;
		}
		const prefix = m[1]!.toLowerCase();
		const quote = m[2]!;
		const start = this.pos + m[1]!.length;
		const end = skipString(this.src, start);
		if (end < 0) {
			this.pos = this.src.length;
			return UNKNOWN;
		}
		const body = this.src.slice(start + quote.length, end - (quote.length - 1));
		this.pos = end + 1;
		const raw = prefix.includes('r');
		const interpolates = prefix.includes('f') || quote === '`' || (quote === '"' && this.lang !== 'python' && this.lang !== 'node') || (quote === '"' && this.lang === 'php');
		return this.decode(body, raw, prefix.includes('f') || quote === '`', interpolates && (this.lang === 'ruby' || this.lang === 'php' || this.lang === 'perl'), quote);
	}

	private decode(body: string, raw: boolean, braces: boolean, sigils: boolean, quote: string): ScanValue {
		let text = '';
		let exact = true;
		for (let i = 0; i < body.length; i++) {
			const ch = body[i]!;
			if (ch === '\\' && !raw && quote !== '\'' || (ch === '\\' && quote === '\'' && (body[i + 1] === '\\' || body[i + 1] === '\''))) {
				const next = body[++i];
				const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0' };
				text += next === undefined ? '' : (map[next] ?? next);
				continue;
			}
			if (braces && ch === '$' && body[i + 1] === '{' && this.lang === 'node' || braces && this.lang === 'python' && ch === '{' && body[i + 1] !== '{') {
				const open = ch === '$' ? i + 1 : i;
				const end = matchClose(body, open);
				if (end < 0) {
					return { text, exact: false };
				}
				const inner = body.slice(open + 1, end).replace(/!r$|:[^}]*$/, '');
				const value = new ExprParser(inner, this.lang, this.host, this.lookup).parse();
				if (!value.exact) {
					return { text: text + value.text, exact: false };
				}
				text += value.text;
				i = end;
				continue;
			}
			if (braces && this.lang === 'python' && ch === '{' && body[i + 1] === '{') {
				text += '{';
				i++;
				continue;
			}
			if (this.lang === 'ruby' && ch === '#' && body[i + 1] === '{' && quote !== '\'') {
				const end = matchClose(body, i + 1);
				if (end < 0) {
					return { text, exact: false };
				}
				const value = new ExprParser(body.slice(i + 2, end), this.lang, this.host, this.lookup).parse();
				if (!value.exact) {
					return { text: text + value.text, exact: false };
				}
				text += value.text;
				i = end;
				continue;
			}
			if (sigils && ch === '$') {
				const m = /^\$\{?([A-Za-z_]\w*)\}?/.exec(body.slice(i));
				if (m) {
					const value = this.lookup(m[1]!);
					if (!value.exact) {
						return { text: text + value.text, exact: false };
					}
					text += value.text;
					i += m[0].length - 1;
					continue;
				}
			}
			text += ch;
		}
		return { text, exact };
	}
}

function cutPlaceholder(text: string): string {
	const at = text.search(/%[sdrfi(]|\{[^}]*\}/);
	return at < 0 ? text : text.slice(0, at);
}

function concat(a: ScanValue, b: ScanValue): ScanValue {
	if (!a.exact) {
		return a;
	}
	return { text: a.text + b.text, exact: b.exact };
}

function joinPath(a: ScanValue, b: ScanValue): ScanValue {
	if (!a.exact && !b.exact) {
		return a;
	}
	if (b.exact && b.text.startsWith('/')) {
		return b;
	}
	if (!b.exact && b.text.startsWith('/')) {
		return b;
	}
	if (!a.exact) {
		return a;
	}
	if (a.text === '') {
		return b;
	}
	return { text: a.text + (a.text.endsWith('/') ? '' : '/') + b.text, exact: b.exact };
}

/** Node's `path.join` does not restart at an absolute argument. */
function joinNode(a: ScanValue, b: ScanValue): ScanValue {
	if (!a.exact) {
		return a;
	}
	if (a.text === '') {
		return b;
	}
	return { text: a.text + (a.text.endsWith('/') || b.text.startsWith('/') ? '' : '/') + b.text, exact: b.exact };
}
