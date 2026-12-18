/**
 * Text processing of the Teenva knowledge engine: tokenizer, stemmer, error normaliser, query classifier, glob matcher.
 *
 * A 1:1 port of `teenvaai-ai-web/backend/tnv/utils/knowledge_engine.py`. The index in the pack was built with the Python
 * version, so every function here must give the same answer for the same input. The golden vectors in
 * `backend/knowledge/eval/tokenizer-vectors.json` (135 of them) pin this; `test/knowledge-engine.test.ts` runs all of them.
 * ASCII only: non-ASCII letters are separators, never lower-cased or stemmed.
 */

export const PACK_TOKENIZER_VERSION = 1;
export const TRIGGER_MAX_N = 6;

export const STOPWORDS: readonly string[] = ('a about all also am an and any are as at be been but by can could did do does for from get got had has have '
	+ 'here how i if in into is it its just let lets like make may me might must my need needs no not of off on or '
	+ 'our out over please shall should so some than that the their them then there these they this those to too '
	+ 'up us use used uses using very want wants was we were what when where which who why will with without would '
	+ 'yes you your').split(' ').sort();

export const PHRASES: readonly (readonly [string, string])[] = [
	['n+1', ' n1 '], ['c#', ' csharp '], ['c++', ' cpp '], ['.net', ' dotnet '], ['node.js', ' nodejs '],
	['next.js', ' nextjs '], ['e-mail', ' email '],
];

/** Python `str.split()` / `str.strip()` whitespace (not the same set as the JS `\s`). */
const PY_SPACE = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`);
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g');
const PY_LINE_BREAK = /\r\n|[\n\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/;

export function pyStrip(text: string): string {
	return text.replace(PY_STRIP, '');
}

export function ascii_lower(text: string): string {
	let out = '';
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 65 && c <= 90) {
			out += text.slice(start, i) + String.fromCharCode(c + 32);
			start = i + 1;
		}
	}
	return start === 0 ? text : out + text.slice(start);
}

export const asciiLower = ascii_lower;

function isUp(c: string): boolean {
	return c >= 'A' && c <= 'Z';
}

function isLow(c: string): boolean {
	return c >= 'a' && c <= 'z';
}

function isDigit(c: string): boolean {
	return c >= '0' && c <= '9';
}

export function camelParts(word: string): string[] {
	const parts: string[] = [];
	let start = 0;
	const n = word.length;
	for (let i = 1; i < n; i++) {
		const prev = word[i - 1];
		const cur = word[i];
		const nxt = i + 1 < n ? word[i + 1] : '';
		if ((isLow(prev) || isDigit(prev)) && isUp(cur)) {
			parts.push(word.slice(start, i));
			start = i;
		} else if (isUp(prev) && isUp(cur) && nxt && isLow(nxt)) {
			parts.push(word.slice(start, i));
			start = i;
		}
	}
	parts.push(word.slice(start));
	return parts;
}

export function expandCamel(text: string): string {
	return text.replace(/[A-Za-z0-9]+/g, word => {
		const parts = camelParts(word);
		return parts.length < 2 ? word : `${word} ${parts.join(' ')}`;
	});
}

const DOUBLE_OK = 'bdfgmnprt';

function undouble(w: string): string {
	if (w.length >= 4 && w[w.length - 1] === w[w.length - 2] && DOUBLE_OK.includes(w[w.length - 1])) {
		return w.slice(0, -1);
	}
	return w;
}

const HAS_DIGIT = /[0-9]/;

/** Deterministic suffix stripper (PACK-FORMAT 5.2). */
export function stem(input: string): string {
	let w = input;
	if (w.length <= 3 || HAS_DIGIT.test(w)) {
		return w;
	}
	if (w.endsWith('sses')) {
		w = w.slice(0, -2);
	} else if (w.endsWith('ies') && w.length > 4) {
		w = `${w.slice(0, -3)}y`;
	} else if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) {
		// unchanged
	} else if (w.endsWith('s')) {
		w = w.slice(0, -1);
	}
	if (w.endsWith('ied') && w.length > 4) {
		w = `${w.slice(0, -3)}y`;
	} else if (w.endsWith('ing') && w.length - 3 >= 3) {
		w = undouble(w.slice(0, -3));
	} else if (w.endsWith('ed') && w.length - 2 >= 3) {
		w = undouble(w.slice(0, -2));
	}
	if (w.endsWith('e') && w.length > 4) {
		w = w.slice(0, -1);
	}
	return w;
}

export class Tokenizer {
	readonly stop: ReadonlySet<string>;
	readonly phrases: readonly (readonly [string, string])[];

	constructor(stopwords: Iterable<string> = STOPWORDS, phrases: readonly (readonly [string, string])[] = PHRASES) {
		this.stop = new Set(stopwords);
		this.phrases = phrases;
	}

	words(text: string, camel = false): string[] {
		let t = ascii_lower(camel ? expandCamel(text) : text);
		for (const [src, dst] of this.phrases) {
			if (t.includes(src)) {
				t = t.split(src).join(dst);
			}
		}
		const out: string[] = [];
		const re = /[a-z0-9]+/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(t)) !== null) {
			out.push(m[0]);
		}
		return out;
	}

	tokenize(text: string, camel = false): string[] {
		const out: string[] = [];
		for (const w of this.words(text, camel)) {
			if (w.length < 2 || this.stop.has(w)) {
				continue;
			}
			out.push(stem(w));
		}
		return out;
	}
}

export const DEFAULT_TOKENIZER = new Tokenizer();

/**
 * Chore intent (K5d, PACK-FORMAT 8.2): after the leading filler words, does the query open with a mechanical operation
 * verb (`install`, `run`, `rename`, `git`, ...)? `words` are the tokenizer's `words`. Twin of `chore_intent` in
 * knowledge_engine.py.
 */
export function isChoreIntent(words: readonly string[], chore: { fillers: ReadonlySet<string>; verbs: ReadonlySet<string> } | undefined): boolean {
	if (!chore) {
		return false;
	}
	for (const w of words) {
		if (chore.fillers.has(w)) {
			continue;
		}
		return chore.verbs.has(w);
	}
	return false;
}

// ------------------------------------------------------------------------------------------------------------
// Error normalisation (class `error`)
// ------------------------------------------------------------------------------------------------------------

const W = 'A-Za-z0-9_';
const RE_URL = /https?:\/\/\S+/g;
const RE_WIN_PATH = /[A-Za-z]:\\[^\s'"]+/g;
const RE_PATH = new RegExp(`(?:[A-Za-z]:)?[\\\\/]?(?:[${W}.@~+-]+[\\\\/])+[${W}.@~+-]*`, 'g');
const RE_IP = /\b[0-9]{1,3}(?:\.[0-9]{1,3}){3}\b/g;
const RE_PORT_LINE = /:+[0-9]+(?::[0-9]+)*/g;
const RE_LINE_NO = /\b(?:line|lineno|ln)\s+[0-9]+/gi;
const RE_HEX = /\b0x[0-9a-fA-F]+\b/g;
const RE_UUID = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const RE_LONG_HEX = /\b[0-9a-fA-F]{8,}\b/g;
const RE_LONG_NUM = /\b[0-9]{5,}\b/g;
const RE_FRAME = /^(?:at\s|File\s+"|\^+$|[~^\s]+$|[0-9]+\s*\||\.\.\.\s|in\s+<)/;
const RE_ERR_LINE = new RegExp(
	`(?:[A-Za-z_][${W}.]*(?:Error|Exception|Warning|Exit)\\b|^\\s*(?:Error|ERROR|FATAL|Fatal|fatal|panic|Warning|WARN|CONFLICT)\\b|`
	+ '\\bUncaught\\b|\\bE[A-Z]{4,}\\b|\\bfailed\\b|\\bcannot\\b|\\bcan\'t\\b|\\bnot found\\b|\\bdenied\\b|\\bdeadlock\\b|\\bblocked by\\b|'
	+ '\\bx509\\b|\\bFATAL:|\\bpanic:|\\bconnection (?:refused|reset)\\b|\\bHTTP/[0-9](?:\\.[0-9])?"?\\s+[45][0-9][0-9]\\b|'
	+ '\\b(?:status|status_code|statuscode|code)[=: ]\\s*"?[45][0-9][0-9]\\b|\\bSQLSTATE\\b|\\bnpm ERR!|\\bcertificate\\b.*\\b(?:verify|expired|invalid|unknown))');

/** Reduce a pasted error or traceback to the words that identify the failure (PACK-FORMAT 5.3). */
export function normalizeError(text: string): string {
	let lines = text.split(PY_LINE_BREAK).map(pyStrip).filter(line => line.length > 0);
	lines = lines.filter(line => !RE_FRAME.test(line));
	if (lines.length > 4) {
		const hits = lines.filter(line => RE_ERR_LINE.test(line));
		lines = hits.length ? hits.slice(0, 4) : lines.slice(-3);
	}
	let s = lines.join(' ');
	s = s.replace(RE_URL, ' ');
	s = s.replace(RE_WIN_PATH, ' ');
	s = s.replace(RE_PATH, ' ');
	s = s.replace(RE_IP, ' ');
	s = s.replace(RE_PORT_LINE, ' ');
	s = s.replace(RE_LINE_NO, ' ');
	s = s.replace(RE_UUID, ' ');
	s = s.replace(RE_HEX, ' ');
	s = s.replace(RE_LONG_HEX, ' ');
	s = s.replace(RE_LONG_NUM, ' ');
	s = pyStrip(s).split(PY_SPACE_RUN).filter(Boolean).join(' ');
	return s.slice(0, 300);
}

// ------------------------------------------------------------------------------------------------------------
// Query classifier
// ------------------------------------------------------------------------------------------------------------

const RE_ID = /\b[A-Za-z][A-Za-z0-9]{1,5}-[A-Za-z0-9]{2,8}-[0-9]{3}\b/g;
const ERROR_RES: readonly RegExp[] = [
	new RegExp(`\\b[A-Za-z_][${W}.]*(?:Error|Exception|Warning|Exit)\\b\\s*[:(]`),
	/^\s*(?:Error|ERROR|FATAL|Fatal|fatal|panic|Warning|WARN|CONFLICT|Traceback|Uncaught)\b/,
	new RegExp(`^\\s*[A-Za-z_][${W}]*(?:\\.[A-Za-z_][${W}]*)+:\\s`),
	/\bE[A-Z]{4,}\b/,
	/\bUncaught\b|Traceback \(most recent|\bsegmentation fault\b|\bstack trace\b|\bcommand not found\b/i,
	/\b(?:permission denied|no such (?:file|table|module)|deadlock detected|has been blocked by|is not defined|is not a function|cannot find module|cannot read propert)/i,
	/\bx509\b|\bFATAL:|\bpanic:|\bTraceback\b|\bnpm ERR!|\bSQLSTATE\b|\bSIG(?:SEGV|ABRT|KILL|BUS)\b|\bOOMKilled\b/,
	/\b(?:Error|ERROR|FATAL|CRITICAL|Exception|EXCEPTION)\s*:\s/,
	/\[(?:ERROR|FATAL|CRITICAL|SEVERE|error|fatal)\]|[0-9]{4}-[0-9][0-9]-[0-9][0-9][ T][0-9:.,]+Z?\s+\[?(?:ERROR|FATAL|CRITICAL)\b/,
	new RegExp(`\\b[A-Z][${W}]*(?:Exception|Error)\\b`),
	/\bHTTP\/[0-9](?:\.[0-9])?"?\s+[45][0-9][0-9]\b|"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/[0-9](?:\.[0-9])?"\s+[45][0-9][0-9]\b/,
	/\b(?:status|status_code|statuscode|http_status)[=: ]\s*"?[45][0-9][0-9]\b|\b[45][0-9][0-9]\s+(?:Bad Gateway|Internal Server Error|Service Unavailable|Gateway Time-?out|Not Found|Forbidden|Unauthorized|Too Many Requests)\b/,
	/\b(?:connection (?:refused|reset by peer|timed out)|no route to host|certificate (?:verify failed|has expired|signed by unknown)|unable to verify the first certificate|CERTIFICATE_VERIFY_FAILED|exit(?:ed with)? (?:code|status) [1-9][0-9]*)/i,
];
const CONCEPT_RES: readonly RegExp[] = [
	/^\s*(?:what\s+(?:is|are|does|do|was|were)\b|what's\b|why\b|when\s+(?:should|would|is|are|do)\b|how\s+does\b|explain\b|define\b|difference\b)/i,
	/\bdifference between\b|\b(?:versus|vs\.?)\b/i,
];
const SMELL_RES: readonly RegExp[] = [
	/\btoo\s+(?:many|long|big|large|much|deep|complex|nested)\b/i,
	/\b(?:copy[- ]?past\w*|duplicat\w*|repeated|scattered)\b/i,
	/\bkeeps?\s+growing\b|\bdoes\s+everything\b|\bimpossible to (?:read|follow|test)\b|\bhard to (?:read|follow|test|maintain)\b/i,
	/\b[0-9]+\s+(?:lines|parameters|params|arguments|args|levels)\b/i,
	/\bmagic\s+(?:number|string|value)s?\b|\bcommented[- ]out\b|\bdead code\b|\bgod\s+(?:class|object)\b/i,
	/\b(?:global|module[- ]level)\s+(?:variable|state)s?\b|\bswallow\w*|\bempty\s+(?:catch|except)\b/i,
	/\b(?:inside|in)\s+(?:a|the|every)\s+loop\b|\bnested\s+(?:if|loop)s?\b|\bhard[- ]?coded\b|\bsleep\(/i,
	/\b(?:flaky|sometimes\s+fails?|now and then|only\s+pass(?:es)?\s+when|passes?\s+only)\b/i,
];

export function extractIds(text: string): string[] {
	const seen: string[] = [];
	const re = new RegExp(RE_ID.source, 'g');
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const id = m[0].toUpperCase();
		if (!seen.includes(id)) {
			seen.push(id);
		}
	}
	return seen;
}

export type QueryClass = 'id' | 'error' | 'concept' | 'smell' | 'task';

/** One of id, error, concept, smell, task. `known` says whether an id exists (or redirects); omitted: any id-shaped token counts. */
export function classify(text: string, known?: (id: string) => boolean): QueryClass {
	const ids = extractIds(text);
	if (ids.length && (!known || ids.some(known))) {
		return 'id';
	}
	for (const rx of ERROR_RES) {
		if (rx.test(text)) {
			return 'error';
		}
	}
	for (const rx of CONCEPT_RES) {
		if (rx.test(text)) {
			return 'concept';
		}
	}
	for (const rx of SMELL_RES) {
		if (rx.test(text)) {
			return 'smell';
		}
	}
	return 'task';
}

// ------------------------------------------------------------------------------------------------------------
// Glob matching
// ------------------------------------------------------------------------------------------------------------

const RE_SPECIAL = '.^$+{}()|[]\\';

/** `**\/` = zero or more directories, `**` = anything, `*` = anything but `/`, `?` = one character but `/`. */
export function globToRegex(pattern: string): string {
	const out: string[] = ['^'];
	let i = 0;
	const n = pattern.length;
	while (i < n) {
		const c = pattern[i];
		if (c === '*') {
			if (pattern.startsWith('**/', i)) {
				out.push('(?:.*/)?');
				i += 3;
				continue;
			}
			if (pattern.startsWith('**', i)) {
				out.push('.*');
				i += 2;
				continue;
			}
			out.push('[^/]*');
		} else if (c === '?') {
			out.push('[^/]');
		} else if (RE_SPECIAL.includes(c)) {
			out.push(`\\${c}`);
		} else {
			out.push(c);
		}
		i++;
	}
	out.push('$');
	return out.join('');
}

export function normalizePath(path: string): string {
	let p = path.replace(/\\/g, '/');
	while (p.startsWith('./')) {
		p = p.slice(2);
	}
	return p;
}

const GLOB_CACHE = new Map<string, RegExp>();

export function globMatch(pattern: string, path: string): boolean {
	let rx = GLOB_CACHE.get(pattern);
	if (!rx) {
		rx = new RegExp(globToRegex(pattern));
		GLOB_CACHE.set(pattern, rx);
	}
	return rx.test(normalizePath(path));
}

/** About 4 characters per token (the Python estimate). */
export function estimateTokens(text: string): number {
	return Math.floor((text.length + 3) / 4);
}
