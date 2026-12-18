/**
 * A small, conservative POSIX-ish shell parser. It exists so the workspace boundary guard can look at
 * what a command would do instead of pattern-matching its text. It is not a full shell: it covers
 * quotes, escapes, `;` `&&` `||` `|` `&` newlines, redirects, here-docs, subshells, groups, `$(...)`,
 * backticks, `${...}`, process substitution, simple assignments, and the common compound commands
 * (if / while / until / for / case / functions). Anything else throws `ShellParseError`, and the caller
 * falls back to a heuristic.
 */

export type WordPart =
	| { t: 'lit'; text: string; quoted: boolean }
	| { t: 'var'; name: string; quoted: boolean; op?: string; arg?: string }
	| { t: 'cmd'; script: Script; quoted: boolean }
	| { t: 'proc'; script: Script }
	/** Arithmetic, arrays, and anything else whose value cannot be known statically. */
	| { t: 'dyn'; quoted: boolean };

export interface Word {
	parts: WordPart[];
	/** The source text of the word, for messages. */
	raw: string;
}

export interface Redirect {
	fd: string;
	op: string;
	target: Word;
	/** Here-doc body, when `op` is `<<` or `<<-`. */
	body?: string;
	/** True when the here-doc delimiter was quoted, so the body is literal. */
	bodyQuoted?: boolean;
}

export interface Assign {
	name: string;
	append: boolean;
	value: Word;
}

export interface Simple {
	kind: 'simple';
	assigns: Assign[];
	words: Word[];
	redirects: Redirect[];
}
export interface Subshell {
	kind: 'subshell' | 'group';
	body: Script;
	redirects: Redirect[];
}
export interface ForLoop {
	kind: 'for';
	name: string;
	list: Word[] | undefined;
	body: Script;
	redirects: Redirect[];
}
export interface CaseCmd {
	kind: 'case';
	subject: Word;
	clauses: Script[];
	redirects: Redirect[];
}
/** if / while / until: every part runs in order for the purpose of judging. */
export interface CondCmd {
	kind: 'cond';
	scripts: Script[];
	redirects: Redirect[];
}
/** `[[ ... ]]`: only its command substitutions matter. */
export interface TestCmd {
	kind: 'test';
	word: Word;
}
export type Command = Simple | Subshell | ForLoop | CaseCmd | CondCmd | TestCmd;

export interface Pipeline {
	commands: Command[];
	negated: boolean;
}
export interface ListItem {
	pipeline: Pipeline;
	op: ';' | '&&' | '||' | '&' | '';
}
export interface Script {
	items: ListItem[];
}

export class ShellParseError extends Error { }

const MAX_DEPTH = 8;
const MAX_SOURCE = 200_000;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

export function parseShell(source: string, depth = 0): Script {
	if (source.length > MAX_SOURCE) {
		throw new ShellParseError('command too long to check');
	}
	if (depth > MAX_DEPTH) {
		throw new ShellParseError('commands nested too deeply');
	}
	const parser = new Parser(source, depth);
	const script = parser.parseList(new Set(), false);
	if (!parser.atEnd()) {
		throw new ShellParseError(`unexpected ${JSON.stringify(parser.peekChar())}`);
	}
	return script;
}

/** Parses text the way the inside of double quotes is parsed: expansions only, no word splitting. */
export function parseDoubleQuoted(text: string, depth = 0): Word {
	const parser = new Parser(text, depth);
	return parser.parseQuotedText();
}

/** Decodes the body of `$'...'`. */
function ansiC(body: string): string {
	let out = '';
	for (let i = 0; i < body.length; i++) {
		const ch = body[i]!;
		if (ch !== '\\') {
			out += ch;
			continue;
		}
		const next = body[++i];
		switch (next) {
			case 'n': out += '\n'; break;
			case 't': out += '\t'; break;
			case 'r': out += '\r'; break;
			case 'a': out += '\x07'; break;
			case 'b': out += '\b'; break;
			case 'e': case 'E': out += '\x1b'; break;
			case 'f': out += '\f'; break;
			case 'v': out += '\v'; break;
			case '\\': out += '\\'; break;
			case '\'': out += '\''; break;
			case '"': out += '"'; break;
			case 'x': {
				const m = /^[0-9a-fA-F]{1,2}/.exec(body.slice(i + 1));
				if (m) {
					out += String.fromCharCode(parseInt(m[0], 16));
					i += m[0].length;
				}
				break;
			}
			case 'u': case 'U': {
				const m = new RegExp(`^[0-9a-fA-F]{1,${next === 'u' ? 4 : 8}}`).exec(body.slice(i + 1));
				if (m) {
					out += String.fromCodePoint(parseInt(m[0], 16));
					i += m[0].length;
				}
				break;
			}
			default: {
				const m = /^[0-7]{1,3}/.exec(body.slice(i));
				if (m) {
					out += String.fromCharCode(parseInt(m[0], 8));
					i += m[0].length - 1;
				} else if (next !== undefined) {
					out += `\\${next}`;
				}
			}
		}
	}
	return out;
}

interface PendingHeredoc {
	redirect: Redirect;
	delimiter: string;
	strip: boolean;
}

class Parser {
	private pos = 0;
	private pending: PendingHeredoc[] = [];

	private readonly src: string;
	private readonly depth: number;

	constructor(src: string, depth: number) {
		this.src = src;
		this.depth = depth;
	}

	atEnd(): boolean {
		this.skipBlanks();
		return this.pos >= this.src.length;
	}

	peekChar(): string {
		return this.src[this.pos] ?? '';
	}

	// ----- lists -----

	parseList(stop: ReadonlySet<string>, inParen: boolean): Script {
		const items: ListItem[] = [];
		for (; ;) {
			this.skipBlanksAndNewlines();
			if (this.pos >= this.src.length) {
				break;
			}
			const ch = this.src[this.pos]!;
			if (ch === ')') {
				if (inParen) {
					break;
				}
				throw new ShellParseError('unexpected )');
			}
			if (ch === ';' && this.src[this.pos + 1] === ';') {
				break; // end of a case clause; the caller checks
			}
			if (ch === ';' && (this.src[this.pos + 1] === '&')) {
				break;
			}
			if (stop.size > 0) {
				const word = this.peekBareWord();
				if (word !== undefined && stop.has(word)) {
					break;
				}
			}
			const pipeline = this.parsePipeline();
			this.skipBlanks();
			let op: ListItem['op'] = '';
			const c = this.src[this.pos];
			const n = this.src[this.pos + 1];
			if (c === ';' && n !== ';' && n !== '&') {
				op = ';';
				this.pos++;
			} else if (c === '&' && n === '&') {
				op = '&&';
				this.pos += 2;
			} else if (c === '|' && n === '|') {
				op = '||';
				this.pos += 2;
			} else if (c === '&') {
				op = '&';
				this.pos++;
			} else if (c === '\n') {
				op = ';';
				// The newline itself is consumed by skipBlanksAndNewlines, which also reads here-doc bodies.
			}
			items.push({ pipeline, op });
		}
		return { items };
	}

	private parsePipeline(): Pipeline {
		const commands: Command[] = [];
		let negated = false;
		this.skipBlanks();
		if (this.peekBareWord() === '!' && /\s/.test(this.src[this.pos + 1] ?? ' ')) {
			negated = true;
			this.pos++;
			this.skipBlanks();
		}
		for (; ;) {
			commands.push(this.parseCommand());
			this.skipBlanks();
			if (this.src[this.pos] === '|' && this.src[this.pos + 1] !== '|') {
				this.pos++;
				if (this.src[this.pos] === '&') {
					this.pos++;
				}
				this.skipBlanksAndNewlines();
				continue;
			}
			break;
		}
		return { commands, negated };
	}

	// ----- commands -----

	private parseCommand(): Command {
		this.skipBlanks();
		const ch = this.src[this.pos];
		if (ch === '(') {
			if (this.src[this.pos + 1] === '(') {
				this.pos += 2;
				this.scanBalanced('))', true);
				return { kind: 'simple', assigns: [], words: [], redirects: this.parseRedirectsOnly() };
			}
			this.pos++;
			const body = this.nest(() => this.parseList(new Set(), true));
			this.skipBlanksAndNewlines();
			if (this.src[this.pos] !== ')') {
				throw new ShellParseError('missing )');
			}
			this.pos++;
			return { kind: 'subshell', body, redirects: this.parseRedirectsOnly() };
		}
		const word = this.peekBareWord();
		if (word === '{') {
			this.pos++;
			const body = this.nest(() => this.parseList(new Set(['}']), false));
			this.expectKeyword('}');
			return { kind: 'group', body, redirects: this.parseRedirectsOnly() };
		}
		if (word === 'if') {
			return this.parseIf();
		}
		if (word === 'while' || word === 'until') {
			this.consumeWord();
			const cond = this.nest(() => this.parseList(new Set(['do']), false));
			this.expectKeyword('do');
			const body = this.nest(() => this.parseList(new Set(['done']), false));
			this.expectKeyword('done');
			return { kind: 'cond', scripts: [cond, body], redirects: this.parseRedirectsOnly() };
		}
		if (word === 'for' || word === 'select') {
			return this.parseFor();
		}
		if (word === 'case') {
			return this.parseCase();
		}
		if (word === 'function') {
			return this.parseFunction();
		}
		if (word === '[[') {
			return this.parseTest();
		}
		return this.parseSimple();
	}

	private parseIf(): Command {
		this.consumeWord();
		const scripts: Script[] = [];
		scripts.push(this.nest(() => this.parseList(new Set(['then']), false)));
		this.expectKeyword('then');
		scripts.push(this.nest(() => this.parseList(new Set(['elif', 'else', 'fi']), false)));
		for (; ;) {
			const word = this.peekBareWord();
			if (word === 'elif') {
				this.consumeWord();
				scripts.push(this.nest(() => this.parseList(new Set(['then']), false)));
				this.expectKeyword('then');
				scripts.push(this.nest(() => this.parseList(new Set(['elif', 'else', 'fi']), false)));
				continue;
			}
			if (word === 'else') {
				this.consumeWord();
				scripts.push(this.nest(() => this.parseList(new Set(['fi']), false)));
				continue;
			}
			break;
		}
		this.expectKeyword('fi');
		return { kind: 'cond', scripts, redirects: this.parseRedirectsOnly() };
	}

	private parseFor(): Command {
		this.consumeWord();
		this.skipBlanks();
		if (this.src[this.pos] === '(') {
			throw new ShellParseError('arithmetic for loops are not supported');
		}
		const nameMatch = NAME.exec(this.src.slice(this.pos));
		if (!nameMatch) {
			throw new ShellParseError('for needs a variable name');
		}
		const name = nameMatch[0];
		this.pos += name.length;
		this.skipBlanks();
		let list: Word[] | undefined;
		if (this.peekBareWord() === 'in') {
			this.consumeWord();
			list = [];
			for (; ;) {
				this.skipBlanks();
				const c = this.src[this.pos];
				if (c === ';' || c === '\n' || c === undefined) {
					break;
				}
				list.push(this.readWord());
			}
		}
		this.skipBlanks();
		if (this.src[this.pos] === ';') {
			this.pos++;
		}
		this.skipBlanksAndNewlines();
		this.expectKeyword('do');
		const body = this.nest(() => this.parseList(new Set(['done']), false));
		this.expectKeyword('done');
		return { kind: 'for', name, list, body, redirects: this.parseRedirectsOnly() };
	}

	private parseCase(): Command {
		this.consumeWord();
		this.skipBlanks();
		const subject = this.readWord();
		this.skipBlanksAndNewlines();
		this.expectKeyword('in');
		const clauses: Script[] = [];
		for (; ;) {
			this.skipBlanksAndNewlines();
			while (this.src[this.pos] === ';') {
				this.pos++;
				this.skipBlanksAndNewlines();
			}
			if (this.peekBareWord() === 'esac') {
				this.consumeWord();
				break;
			}
			if (this.pos >= this.src.length) {
				throw new ShellParseError('missing esac');
			}
			if (this.src[this.pos] === '(') {
				this.pos++;
			}
			for (; ;) {
				this.skipBlanks();
				if (this.src[this.pos] === ')') {
					this.pos++;
					break;
				}
				if (this.src[this.pos] === '|') {
					this.pos++;
					continue;
				}
				if (this.pos >= this.src.length) {
					throw new ShellParseError('bad case pattern');
				}
				this.readWord();
			}
			clauses.push(this.nest(() => this.parseList(new Set(['esac']), false)));
		}
		return { kind: 'case', subject, clauses, redirects: this.parseRedirectsOnly() };
	}

	private parseFunction(): Command {
		this.consumeWord();
		this.skipBlanks();
		const name = NAME.exec(this.src.slice(this.pos));
		if (!name) {
			throw new ShellParseError('function needs a name');
		}
		this.pos += name[0].length;
		this.skipBlanks();
		if (this.src[this.pos] === '(') {
			this.pos++;
			this.skipBlanks();
			if (this.src[this.pos] !== ')') {
				throw new ShellParseError('bad function header');
			}
			this.pos++;
		}
		this.skipBlanksAndNewlines();
		const body = this.parseCommand();
		return { kind: 'group', body: { items: [{ pipeline: { commands: [body], negated: false }, op: '' }] }, redirects: [] };
	}

	private parseTest(): Command {
		this.consumeWord();
		const start = this.pos;
		let quote: string | undefined;
		for (; this.pos < this.src.length; this.pos++) {
			const ch = this.src[this.pos]!;
			if (quote) {
				if (ch === '\\' && quote === '"') {
					this.pos++;
				} else if (ch === quote) {
					quote = undefined;
				}
				continue;
			}
			if (ch === '\\') {
				this.pos++;
				continue;
			}
			if (ch === '"' || ch === '\'') {
				quote = ch;
				continue;
			}
			if (ch === ']' && this.src[this.pos + 1] === ']' && /[\s;]/.test(this.src[this.pos - 1] ?? ' ')) {
				break;
			}
		}
		if (this.pos >= this.src.length) {
			throw new ShellParseError('missing ]]');
		}
		const text = this.src.slice(start, this.pos);
		this.pos += 2;
		const word = new Parser(text, this.depth + 1).parseQuotedText();
		return { kind: 'test', word };
	}

	private parseSimple(): Command {
		const assigns: Assign[] = [];
		const words: Word[] = [];
		const redirects: Redirect[] = [];
		for (; ;) {
			this.skipBlanks();
			const c = this.src[this.pos];
			if (c === undefined || c === '\n' || c === ';' || c === '|' || c === ')' || (c === '&' && this.src[this.pos + 1] !== '>')) {
				break;
			}
			const redirect = this.tryRedirect();
			if (redirect) {
				redirects.push(redirect);
				continue;
			}
			if (words.length === 0) {
				const assign = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(this.src.slice(this.pos));
				if (assign) {
					const word = this.readWord();
					const first = word.parts[0];
					if (first && first.t === 'lit') {
						const prefixLength = assign[0].length;
						const rest: WordPart[] = [...word.parts];
						const remaining = first.text.slice(prefixLength);
						if (remaining) {
							rest[0] = { ...first, text: remaining };
						} else {
							rest.shift();
						}
						assigns.push({ name: assign[1]!, append: assign[2] === '+', value: { parts: rest, raw: word.raw.slice(prefixLength) } });
						continue;
					}
				}
			}
			const before = this.pos;
			const word = this.readWord();
			if (this.pos === before) {
				throw new ShellParseError(`unexpected ${JSON.stringify(this.src[this.pos] ?? 'end of input')}`);
			}
			if (words.length === 0 && word.parts.length === 1 && word.parts[0]!.t === 'lit') {
				// name() { ... }
				let look = this.pos;
				while (this.src[look] === ' ' || this.src[look] === '\t') {
					look++;
				}
				if (this.src[look] === '(') {
					this.pos = look + 1;
					this.skipBlanks();
					if (this.src[this.pos] !== ')') {
						throw new ShellParseError('unexpected (');
					}
					this.pos++;
					this.skipBlanksAndNewlines();
					const body = this.parseCommand();
					return { kind: 'group', body: { items: [{ pipeline: { commands: [body], negated: false }, op: '' }] }, redirects: [] };
				}
			}
			words.push(word);
		}
		if (assigns.length === 0 && words.length === 0 && redirects.length === 0) {
			throw new ShellParseError(`unexpected ${JSON.stringify(this.src[this.pos] ?? 'end of input')}`);
		}
		return { kind: 'simple', assigns, words, redirects };
	}

	private parseRedirectsOnly(): Redirect[] {
		const redirects: Redirect[] = [];
		for (; ;) {
			this.skipBlanks();
			const redirect = this.tryRedirect();
			if (!redirect) {
				return redirects;
			}
			redirects.push(redirect);
		}
	}

	private tryRedirect(): Redirect | undefined {
		const rest = this.src.slice(this.pos, this.pos + 8);
		const m = /^(\d*)(&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)(?!\()/.exec(rest);
		if (!m) {
			return undefined;
		}
		if (m[1] && /[A-Za-z_]/.test(this.src[this.pos - 1] ?? ' ')) {
			return undefined;
		}
		this.pos += m[0].length;
		this.skipBlanks();
		const op = m[2]!;
		if (this.pos >= this.src.length || /[\n;|)]/.test(this.src[this.pos]!)) {
			throw new ShellParseError('redirect without a target');
		}
		const target = this.readWord();
		const redirect: Redirect = { fd: m[1]!, op, target };
		if (op === '<<' || op === '<<-') {
			const quoted = target.parts.some(part => (part.t === 'lit' && part.quoted));
			const delimiter = target.parts.map(part => part.t === 'lit' ? part.text : '').join('');
			redirect.bodyQuoted = quoted;
			this.pending.push({ redirect, delimiter, strip: op === '<<-' });
		}
		return redirect;
	}

	// ----- words -----

	private readWord(): Word {
		const start = this.pos;
		const parts: WordPart[] = [];
		const push = (part: WordPart) => {
			const last = parts.at(-1);
			if (part.t === 'lit' && last && last.t === 'lit' && last.quoted === part.quoted) {
				last.text += part.text;
				return;
			}
			parts.push(part);
		};
		while (this.pos < this.src.length) {
			const ch = this.src[this.pos]!;
			if (/\s/.test(ch) || ch === '|' || ch === ';' || ch === ')' || ch === '&' || ch === '\n') {
				break;
			}
			if (ch === '(') {
				const text = parts.map(p => p.t === 'lit' ? p.text : '').join('');
				if (/^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(text)) {
					this.pos++;
					this.scanBalanced(')', false);
					push({ t: 'dyn', quoted: false });
					continue;
				}
				break;
			}
			if (ch === '<' || ch === '>') {
				if (this.src[this.pos + 1] === '(') {
					this.pos += 2;
					const inner = this.takeBalanced(')');
					push({ t: 'proc', script: parseShell(inner, this.depth + 1) });
					continue;
				}
				break;
			}
			if (ch === '\\') {
				const next = this.src[this.pos + 1];
				this.pos += 2;
				if (next === undefined) {
					break;
				}
				if (next !== '\n') {
					push({ t: 'lit', text: next, quoted: true });
				}
				continue;
			}
			if (ch === '\'') {
				const end = this.src.indexOf('\'', this.pos + 1);
				if (end < 0) {
					throw new ShellParseError('unterminated single quote');
				}
				push({ t: 'lit', text: this.src.slice(this.pos + 1, end), quoted: true });
				this.pos = end + 1;
				continue;
			}
			if (ch === '"') {
				this.pos++;
				for (const part of this.readDouble('"')) {
					push(part);
				}
				continue;
			}
			if (ch === '`') {
				push(this.readBacktick(false));
				continue;
			}
			if (ch === '$') {
				const part = this.readDollar(false);
				if (Array.isArray(part)) {
					part.forEach(push);
				} else {
					push(part);
				}
				continue;
			}
			push({ t: 'lit', text: ch, quoted: false });
			this.pos++;
		}
		return { parts, raw: this.src.slice(start, this.pos) };
	}

	/** Content up to the closing `quote` (already past the opening one). With an empty quote, to the end of input. */
	private readDouble(quote: string): WordPart[] {
		const parts: WordPart[] = [];
		const push = (part: WordPart) => {
			const last = parts.at(-1);
			if (part.t === 'lit' && last && last.t === 'lit' && last.quoted) {
				last.text += part.text;
				return;
			}
			parts.push(part);
		};
		for (; ;) {
			if (this.pos >= this.src.length) {
				if (quote) {
					throw new ShellParseError('unterminated double quote');
				}
				return parts;
			}
			const ch = this.src[this.pos]!;
			if (quote && ch === quote) {
				this.pos++;
				if (parts.length === 0) {
					parts.push({ t: 'lit', text: '', quoted: true });
				}
				return parts;
			}
			if (ch === '\\') {
				const next = this.src[this.pos + 1];
				if (next === undefined) {
					push({ t: 'lit', text: '\\', quoted: true });
					this.pos++;
				} else if (next === '\n') {
					this.pos += 2;
				} else if (next === '$' || next === '`' || next === '"' || next === '\\') {
					push({ t: 'lit', text: next, quoted: true });
					this.pos += 2;
				} else {
					push({ t: 'lit', text: `\\${next}`, quoted: true });
					this.pos += 2;
				}
				continue;
			}
			if (ch === '`') {
				push(this.readBacktick(true));
				continue;
			}
			if (ch === '$') {
				const part = this.readDollar(true);
				if (Array.isArray(part)) {
					part.forEach(push);
				} else {
					push(part);
				}
				continue;
			}
			push({ t: 'lit', text: ch, quoted: true });
			this.pos++;
		}
	}

	/** Parses the whole input as double-quoted text. */
	parseQuotedText(): Word {
		const parts = this.readDouble('');
		return { parts, raw: this.src };
	}

	private readBacktick(quoted: boolean): WordPart {
		this.pos++;
		let inner = '';
		for (; ;) {
			if (this.pos >= this.src.length) {
				throw new ShellParseError('unterminated backtick');
			}
			const ch = this.src[this.pos]!;
			if (ch === '`') {
				this.pos++;
				break;
			}
			if (ch === '\\') {
				const next = this.src[this.pos + 1];
				if (next === '`' || next === '\\' || next === '$') {
					inner += next;
					this.pos += 2;
					continue;
				}
			}
			inner += ch;
			this.pos++;
		}
		return { t: 'cmd', script: parseShell(inner, this.depth + 1), quoted };
	}

	private readDollar(quoted: boolean): WordPart | WordPart[] {
		const next = this.src[this.pos + 1];
		if (next === '(') {
			if (this.src[this.pos + 2] === '(') {
				this.pos += 3;
				this.scanBalanced('))', true);
				return { t: 'dyn', quoted };
			}
			this.pos += 2;
			const inner = this.takeBalanced(')');
			return { t: 'cmd', script: parseShell(inner, this.depth + 1), quoted };
		}
		if (next === '{') {
			this.pos += 2;
			const inner = this.takeBraced();
			return this.parseParam(inner, quoted);
		}
		if (next === '\'' && !quoted) {
			const end = this.findAnsiEnd(this.pos + 2);
			const body = this.src.slice(this.pos + 2, end);
			this.pos = end + 1;
			return { t: 'lit', text: ansiC(body), quoted: true };
		}
		if (next === '"' && !quoted) {
			this.pos += 2;
			return this.readDouble('"');
		}
		if (next !== undefined) {
			const nm = NAME.exec(this.src.slice(this.pos + 1));
			if (nm) {
				this.pos += 1 + nm[0].length;
				return { t: 'var', name: nm[0], quoted };
			}
			if (/[0-9@*#?$!-]/.test(next)) {
				this.pos += 2;
				return { t: 'var', name: next, quoted };
			}
		}
		this.pos++;
		return { t: 'lit', text: '$', quoted };
	}

	private findAnsiEnd(from: number): number {
		for (let i = from; i < this.src.length; i++) {
			if (this.src[i] === '\\') {
				i++;
				continue;
			}
			if (this.src[i] === '\'') {
				return i;
			}
		}
		throw new ShellParseError('unterminated $\'');
	}

	private parseParam(inner: string, quoted: boolean): WordPart {
		if (inner.startsWith('#') || inner.startsWith('!')) {
			return { t: 'dyn', quoted };
		}
		const m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(\[[^\]]*\])?([\s\S]*)$/.exec(inner);
		if (!m) {
			return { t: 'dyn', quoted };
		}
		let name = m[1]!;
		const subscript = m[2];
		if (subscript) {
			if (name === 'BASH_SOURCE' && /^\[(0|@|\*)?\]$/.test(subscript)) {
				name = '0';
			} else {
				return { t: 'dyn', quoted };
			}
		}
		const rest = m[3]!;
		if (!rest) {
			return { t: 'var', name, quoted };
		}
		const op = /^(:-|:=|:\+|:\?|-|=|\+|\?|%%|%|##|#|\/\/|\/|\^\^|\^|,,|,|:|@)/.exec(rest);
		if (!op) {
			return { t: 'dyn', quoted };
		}
		return { t: 'var', name, quoted, op: op[1]!, arg: rest.slice(op[1]!.length) };
	}

	// ----- scanning helpers -----

	/** Reads up to the matching close, returns the inside, and moves past the close. */
	private takeBalanced(close: ')'): string {
		const start = this.pos;
		this.scanBalanced(close, false);
		return this.src.slice(start, this.pos - 1);
	}

	/** Moves past the matching `close` (`)` or `))`). `double` means the close is two characters. */
	private scanBalanced(close: string, double: boolean): void {
		let depth = 1;
		while (this.pos < this.src.length) {
			const ch = this.src[this.pos]!;
			if (ch === '\\') {
				this.pos += 2;
				continue;
			}
			if (ch === '\'') {
				const end = this.src.indexOf('\'', this.pos + 1);
				if (end < 0) {
					break;
				}
				this.pos = end + 1;
				continue;
			}
			if (ch === '"') {
				this.pos++;
				while (this.pos < this.src.length && this.src[this.pos] !== '"') {
					this.pos += this.src[this.pos] === '\\' ? 2 : 1;
				}
				this.pos++;
				continue;
			}
			if (ch === '`') {
				const end = this.src.indexOf('`', this.pos + 1);
				if (end < 0) {
					break;
				}
				this.pos = end + 1;
				continue;
			}
			if (ch === '(') {
				depth++;
			} else if (ch === ')') {
				depth--;
				if (depth === 0) {
					if (double && this.src[this.pos + 1] !== ')') {
						depth = 1; // `$( (a) )` style: keep looking
						this.pos++;
						continue;
					}
					this.pos += double ? 2 : 1;
					return;
				}
			}
			this.pos++;
		}
		throw new ShellParseError(`missing ${close}`);
	}

	private takeBraced(): string {
		const start = this.pos;
		let depth = 1;
		while (this.pos < this.src.length) {
			const ch = this.src[this.pos]!;
			if (ch === '\\') {
				this.pos += 2;
				continue;
			}
			if (ch === '\'' || ch === '"') {
				const end = this.src.indexOf(ch, this.pos + 1);
				if (end < 0) {
					break;
				}
				this.pos = end + 1;
				continue;
			}
			if (ch === '{') {
				depth++;
			} else if (ch === '}') {
				depth--;
				if (depth === 0) {
					const inner = this.src.slice(start, this.pos);
					this.pos++;
					return inner;
				}
			}
			this.pos++;
		}
		throw new ShellParseError('missing }');
	}

	private nest<T>(fn: () => T): T {
		if (this.depth > MAX_DEPTH) {
			throw new ShellParseError('commands nested too deeply');
		}
		return fn();
	}

	// ----- low level -----

	private skipBlanks(): void {
		for (; ;) {
			const ch = this.src[this.pos];
			if (ch === ' ' || ch === '\t' || ch === '\r') {
				this.pos++;
			} else if (ch === '\\' && this.src[this.pos + 1] === '\n') {
				this.pos += 2;
			} else if (ch === '#' && this.atWordStart()) {
				while (this.pos < this.src.length && this.src[this.pos] !== '\n') {
					this.pos++;
				}
			} else {
				return;
			}
		}
	}

	private atWordStart(): boolean {
		const prev = this.src[this.pos - 1];
		return prev === undefined || /[\s;&|()]/.test(prev);
	}

	private skipBlanksAndNewlines(): void {
		for (; ;) {
			this.skipBlanks();
			if (this.src[this.pos] === '\n') {
				this.pos++;
				this.readHeredocBodies();
				continue;
			}
			return;
		}
	}

	private readHeredocBodies(): void {
		const pending = this.pending;
		this.pending = [];
		for (const item of pending) {
			const lines: string[] = [];
			for (; ;) {
				if (this.pos >= this.src.length) {
					break;
				}
				let end = this.src.indexOf('\n', this.pos);
				if (end < 0) {
					end = this.src.length;
				}
				const line = this.src.slice(this.pos, end);
				this.pos = Math.min(end + 1, this.src.length);
				const compare = item.strip ? line.replace(/^\t+/, '') : line;
				if (compare === item.delimiter) {
					break;
				}
				lines.push(item.strip ? compare : line);
			}
			item.redirect.body = lines.length ? `${lines.join('\n')}\n` : '';
		}
	}

	/** The next word when it is plain letters, `{`, `}`, `[[`, or `!`, without consuming it. */
	private peekBareWord(): string | undefined {
		const m = /^([A-Za-z]+|\{|\}|\[\[|!)(?=[\s;&|()]|$)/.exec(this.src.slice(this.pos, this.pos + 16));
		return m ? m[1] : undefined;
	}

	private consumeWord(): void {
		const word = this.peekBareWord();
		if (word === undefined) {
			throw new ShellParseError('expected a keyword');
		}
		this.pos += word.length;
		this.skipBlanks();
	}

	private expectKeyword(keyword: string): void {
		this.skipBlanksAndNewlines();
		if (this.src[this.pos] === ';') {
			this.pos++;
			this.skipBlanksAndNewlines();
		}
		if (this.peekBareWord() !== keyword) {
			throw new ShellParseError(`missing ${keyword}`);
		}
		this.pos += keyword.length;
		this.skipBlanks();
	}
}
