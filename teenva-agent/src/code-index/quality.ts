/**
 * Cheap static quality check (4.6.F2). Flags size and responsibility problems from the code index plus one pass over
 * the source text: function length, parameter count, cyclomatic complexity (estimate), nesting depth, class size,
 * file size, and import fan-out / fan-in. No model is involved and nothing is written.
 *
 * Calibration rule: a finding must be something a reviewer would agree with. Thresholds are deliberately generous
 * (a normal 40-line function never fires), generated, vendored, test and declaration files are skipped, and a metric a
 * language cannot support honestly (nesting in JSX, Ruby block depth) is left out instead of guessed.
 *
 * "Worse since the edit": measurements are cached per file hash in a `QualityBaseline`. When a file has an earlier
 * measurement, only findings that the edit introduced or increased are reported.
 */

import { generatedReason } from './generated.ts';
import { contentHash, extractFileAsync, languageOf } from './extract.ts';
import { isCallableKind, isClassKind, isJudgeablePath, normalizePathText, readWorkspaceFile, usesBraces, type IndexReader } from './analysis-paths.ts';
import { normalizeSymbolKind } from './symbol-kind.ts';

// ---------------------------------------------------------------------------------------------------------------
// Thresholds. Code lines exclude blank lines and comments. A value fires when it is strictly greater.
// ---------------------------------------------------------------------------------------------------------------

export const FUNCTION_CODE_LINES = 60;
export const FUNCTION_PARAMETERS = 6;
export const CONSTRUCTOR_PARAMETERS = 9;
export const FUNCTION_COMPLEXITY = 15;
export const NESTING_DEPTH = 4;
export const CLASS_METHODS = 20;
export const CLASS_CODE_LINES = 400;
export const FILE_CODE_LINES = 600;
export const FILE_FAN_OUT = 25;
export const FILE_FAN_IN = 30;
/** A metric at or above this multiple of its threshold is "high" severity. */
export const HIGH_SEVERITY_FACTOR = 2;
export const DEFAULT_FINDING_LIMIT = 12;
/** A folder scan looks at the most recently changed files first and stops here. */
export const MAX_FILES_PER_SCAN = 150;
const MAX_FILE_CHARS = 1_500_000;
/** Length must grow by at least this many code lines before a larger function counts as "worse". */
const LENGTH_NOISE = 3;

export type QualityMetric = 'function-length' | 'parameters' | 'complexity' | 'nesting' | 'class-methods' | 'class-lines' | 'file-lines' | 'fan-out' | 'fan-in';

export interface QualityFinding {
	path: string;
	line: number;
	endLine: number;
	/** `Class.method`, a function name, or `(file)`. */
	symbol: string;
	metric: QualityMetric;
	value: number;
	threshold: number;
	severity: 'high' | 'medium';
	suggestion: string;
	/** The earlier value, when this finding is a regression against a measurement. Undefined when the item is new or no earlier measurement exists. */
	before?: number;
	/** True when an earlier measurement of the file existed and the item was within its threshold (or absent) then. */
	introduced?: boolean;
}

export interface FunctionMetrics {
	name: string;
	parent: string;
	kind: string;
	line: number;
	endLine: number;
	codeLines: number;
	parameters: number;
	complexity: number;
	/** Control-flow and closure nesting inside the body; 0 when the language cannot be measured honestly. */
	nesting: number;
}

export interface ClassMetrics {
	name: string;
	line: number;
	endLine: number;
	codeLines: number;
	methods: number;
}

export interface FileMetrics {
	path: string;
	language: string;
	codeLines: number;
	fanOut: number;
	functions: FunctionMetrics[];
	classes: ClassMetrics[];
}

export interface SymbolInput {
	name: string;
	kind: string;
	startLine: number;
	endLine: number;
	parent?: string;
	signature?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Source scanning
// ---------------------------------------------------------------------------------------------------------------

/** The source with comments and the inside of string literals blanked out. Same length and the same line breaks. */
export function stripNonCode(content: string, language: string): string {
	const hashComments = language === 'python' || language === 'ruby';
	const slashComments = !hashComments;
	const rust = language === 'rust';
	const out: string[] = [];
	const n = content.length;
	let i = 0;
	const blank = (ch: string): string => (ch === '\n' || ch === '\r' ? ch : ' ');
	while (i < n) {
		const c = content[i];
		const d = content[i + 1];
		if (slashComments && c === '/' && d === '/') {
			while (i < n && content[i] !== '\n') {
				out.push(' ');
				i++;
			}
			continue;
		}
		if (slashComments && c === '/' && d === '*') {
			const end = content.indexOf('*/', i + 2);
			const stop = end < 0 ? n : end + 2;
			for (; i < stop; i++) {
				out.push(blank(content[i]));
			}
			continue;
		}
		if (hashComments && c === '#') {
			while (i < n && content[i] !== '\n') {
				out.push(' ');
				i++;
			}
			continue;
		}
		if ((c === '"' || c === "'") && d === c && content[i + 2] === c) {
			const end = content.indexOf(c.repeat(3), i + 3);
			const stop = end < 0 ? n : end + 3;
			out.push(c, c, c);
			for (i += 3; i < stop - 3 && i < n; i++) {
				out.push(blank(content[i]));
			}
			if (end >= 0) {
				out.push(c, c, c);
				i = stop;
			}
			continue;
		}
		if (c === '"' || c === "'" || (c === '`' && language !== 'python')) {
			if (rust && c === "'" && !/^'(?:\\.|[^'\\])'/.test(content.slice(i, i + 4))) {
				out.push(c);
				i++;
				continue;
			}
			const multiline = c === '`';
			out.push(c);
			i++;
			while (i < n) {
				const ch = content[i];
				if (ch === '\\' && i + 1 < n) {
					out.push(' ', blank(content[i + 1]));
					i += 2;
					continue;
				}
				if (ch === c) {
					out.push(c);
					i++;
					break;
				}
				if (ch === '\n' && !multiline) {
					break;
				}
				out.push(blank(ch));
				i++;
			}
			continue;
		}
		out.push(c);
		i++;
	}
	return out.join('');
}

const C_LIKE_DECISION = /\b(?:if|for|while|case|catch|foreach)\b|&&|\|\||\?\?(?!=)/g;
const PYTHON_DECISION = /\b(?:if|elif|for|while|except|case|and|or)\b/g;
const RUBY_DECISION = /\b(?:if|elsif|unless|while|until|for|when|rescue|and|or)\b|&&|\|\|/g;
const RUST_DECISION = /\b(?:if|for|while|match)\b|&&|\|\|/g;
const TERNARY = /(?<![?.])\?(?=\s)/g;
const TERNARY_LANGUAGES = new Set(['typescript', 'javascript', 'java', 'c', 'cpp', 'csharp', 'php', 'swift', 'svelte', 'vue']);

function decisionPoints(line: string, language: string): number {
	if (!line.trim()) {
		return 0;
	}
	let pattern = C_LIKE_DECISION;
	if (language === 'python') {
		pattern = PYTHON_DECISION;
	} else if (language === 'ruby') {
		pattern = RUBY_DECISION;
	} else if (language === 'rust') {
		pattern = RUST_DECISION;
	}
	let count = (line.match(pattern) ?? []).length;
	if (TERNARY_LANGUAGES.has(language)) {
		count += (line.match(TERNARY) ?? []).length;
	}
	return count;
}

function isBlankLine(line: string): boolean {
	return line.trim().length === 0;
}

function indentOf(line: string): number {
	let width = 0;
	for (const ch of line) {
		if (ch === ' ') {
			width++;
		} else if (ch === '\t') {
			width += 4;
		} else {
			break;
		}
	}
	return width;
}

/** The last line of a callable whose symbol carries no end line (regex extraction), or undefined when it cannot be told. */
function inferEndLine(lines: readonly string[], startLine: number, language: string): number | undefined {
	if (language === 'python') {
		const base = indentOf(lines[startLine - 1] ?? '');
		let last = startLine;
		for (let index = startLine; index < lines.length; index++) {
			if (isBlankLine(lines[index])) {
				continue;
			}
			if (indentOf(lines[index]) <= base) {
				break;
			}
			last = index + 1;
		}
		return last > startLine ? last : undefined;
	}
	if (!usesBraces(language)) {
		return undefined;
	}
	let depth = 0;
	let opened = false;
	for (let index = startLine - 1; index < lines.length && index < startLine + 3000; index++) {
		for (const ch of lines[index]) {
			if (ch === '{') {
				depth++;
				opened = true;
			} else if (ch === '}') {
				depth--;
			}
		}
		if (opened && depth <= 0) {
			return index + 1;
		}
		if (!opened && index >= startLine + 8) {
			return undefined;
		}
	}
	return undefined;
}

const SELF_PARAMETER = /^(?:&?\s*mut\s+)?&?\s*(?:mut\s+)?(?:self|this|cls)\b(?:\s*:.*)?$/;

function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let current = '';
	for (let index = 0; index < text.length; index++) {
		const ch = text[index];
		if (ch === '(' || ch === '[' || ch === '{' || ch === '<') {
			depth++;
		} else if (ch === ')' || ch === ']' || ch === '}' || (ch === '>' && text[index - 1] !== '=' && text[index - 1] !== '-')) {
			depth = Math.max(0, depth - 1);
		}
		if (ch === ',' && depth === 0) {
			parts.push(current);
			current = '';
		} else {
			current += ch;
		}
	}
	if (current.trim()) {
		parts.push(current);
	}
	return parts;
}

function matchParen(text: string, open: number): number {
	let depth = 0;
	for (let index = open; index < text.length; index++) {
		if (text[index] === '(') {
			depth++;
		} else if (text[index] === ')') {
			depth--;
			if (depth === 0) {
				return index;
			}
		}
	}
	return -1;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Number of declared parameters of the callable that starts at `startLine`, or 0 when its parameter list cannot be located. */
function countParameters(lines: readonly string[], startLine: number, name: string, language: string): number {
	const head = lines.slice(startLine - 1, startLine + 7).join('\n');
	let open = -1;
	const named = new RegExp(`\\b${escapeRegExp(name)}\\s*(?:<[^>(]*>)?\\s*\\(`).exec(head);
	if (named) {
		open = named.index + named[0].length - 1;
	} else {
		const arrow = /=\s*(?:async\s*)?\(/.exec(head);
		if (arrow) {
			open = arrow.index + arrow[0].length - 1;
		} else {
			const single = /=\s*(?:async\s*)?[A-Za-z_$][\w$]*\s*=>/.test(head);
			return single ? 1 : 0;
		}
	}
	const close = matchParen(head, open);
	if (close < 0) {
		return 0;
	}
	const parts = splitTopLevel(head.slice(open + 1, close))
		.map(part => part.trim())
		.filter(part => part && part !== '*' && part !== '/' && !SELF_PARAMETER.test(part) && !(language === 'python' && /^\*\*?$/.test(part)));
	return parts.length;
}

type BlockKind = 'control' | 'closure' | 'other';

function classifyBlock(prefix: string, language: string): BlockKind {
	const text = prefix.trim();
	if (/^(?:else\s+if|if|for|foreach|while|switch|catch|try|finally|do|else|synchronized|using|lock|unsafe|loop|match|when|unless)\b/.test(text)) {
		return 'control';
	}
	if (/=>\s*(?::\s*[^{}]+)?$/.test(text) || (/\bfunction\b/.test(text) && language !== 'go') || /\bfunc\s*\([^)]*\)[^{}]*$/.test(text)) {
		return 'closure';
	}
	return 'other';
}

/** Deepest nesting of control-flow blocks and closures in a brace-delimited body, not counting the function's own braces. */
function braceNesting(text: string, language: string): number {
	const stack: boolean[] = [];
	let counted = 0;
	let max = 0;
	let parens = 0;
	let statementStart = 0;
	let ownBodySeen = false;
	for (let index = 0; index < text.length; index++) {
		const ch = text[index];
		if (ch === '(') {
			parens++;
		} else if (ch === ')') {
			parens = Math.max(0, parens - 1);
		} else if (ch === ';' && parens === 0) {
			statementStart = index + 1;
		} else if (ch === '{') {
			const own: boolean = !ownBodySeen && stack.length === 0 && parens === 0;
			ownBodySeen = ownBodySeen || own;
			const kind = own ? 'other' : classifyBlock(text.slice(statementStart, index), language);
			const isCounted = kind !== 'other';
			stack.push(isCounted);
			if (isCounted) {
				counted++;
				max = Math.max(max, counted);
			}
			statementStart = index + 1;
		} else if (ch === '}') {
			if (stack.pop()) {
				counted--;
			}
			statementStart = index + 1;
		}
	}
	return max;
}

function indentNesting(lines: readonly string[]): number {
	const stack: number[] = [];
	let max = 0;
	for (const line of lines) {
		if (isBlankLine(line)) {
			continue;
		}
		const indent = indentOf(line);
		while (stack.length > 0 && stack[stack.length - 1] >= indent) {
			stack.pop();
		}
		if (/^\s*(?:if|for|while|try|with|elif|else|except|finally|match|case|async\s+for|async\s+with)\b/.test(line)) {
			stack.push(indent);
			max = Math.max(max, stack.length);
		}
	}
	return max;
}

function nestingSupported(filePath: string, language: string): boolean {
	if (language === 'ruby' || language === 'svelte' || language === 'vue') {
		return false;
	}
	return !/\.(?:tsx|jsx)$/i.test(filePath);
}

/** Languages whose function bodies this module can measure. Svelte and Vue only get file-level metrics. */
function functionMetricsSupported(language: string): boolean {
	return language !== 'svelte' && language !== 'vue';
}

/**
 * Measure one file. Pure: the caller supplies the text, the symbols (index rows or a fresh extraction) and the number
 * of distinct import specifiers. Callables without a usable range are skipped, never guessed.
 */
export function measureFile(filePath: string, content: string, language: string, symbols: readonly SymbolInput[], fanOut = 0): FileMetrics {
	const stripped = stripNonCode(content, language);
	const lines = stripped.split('\n');
	const codeFlags = lines.map(line => !isBlankLine(line));
	const prefix = new Array<number>(lines.length + 1).fill(0);
	for (let index = 0; index < lines.length; index++) {
		prefix[index + 1] = prefix[index] + (codeFlags[index] ? 1 : 0);
	}
	const codeBetween = (from: number, to: number): number => prefix[Math.min(lines.length, to)] - prefix[Math.max(0, from - 1)];
	const decisions = lines.map(line => decisionPoints(line, language));

	const seen = new Set<string>();
	const callables: Array<SymbolInput & { endLine: number }> = [];
	const classSymbols: SymbolInput[] = [];
	for (const symbol of symbols) {
		const key = `${symbol.name}:${symbol.startLine}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		const kind = normalizeSymbolKind(symbol.kind);
		if (isClassKind(symbol.kind) || kind === 'class') {
			classSymbols.push(symbol);
			continue;
		}
		if (!functionMetricsSupported(language) || (kind !== 'function' && kind !== 'method') || !isCallableKind(symbol.kind)) {
			continue;
		}
		let endLine = symbol.endLine;
		if (!(endLine > symbol.startLine)) {
			const inferred = inferEndLine(lines, symbol.startLine, language);
			if (!inferred) {
				continue;
			}
			endLine = inferred;
		}
		callables.push({ ...symbol, endLine });
	}

	const functions: FunctionMetrics[] = [];
	for (const symbol of callables) {
		const nested = callables.filter(other => other !== symbol && other.startLine >= symbol.startLine && other.endLine <= symbol.endLine && (other.startLine > symbol.startLine || other.endLine < symbol.endLine));
		let complexity = 1;
		for (let line = symbol.startLine; line <= symbol.endLine && line <= lines.length; line++) {
			if (nested.some(inner => line >= inner.startLine && line <= inner.endLine)) {
				continue;
			}
			complexity += decisions[line - 1];
		}
		let nesting = 0;
		if (nestingSupported(filePath, language)) {
			const body = lines.slice(symbol.startLine - 1, symbol.endLine);
			nesting = language === 'python' ? indentNesting(body.slice(1)) : usesBraces(language) ? braceNesting(body.join('\n'), language) : 0;
		}
		functions.push({
			name: symbol.name,
			parent: symbol.parent ?? '',
			kind: normalizeSymbolKind(symbol.kind),
			line: symbol.startLine,
			endLine: symbol.endLine,
			codeLines: codeBetween(symbol.startLine, symbol.endLine),
			parameters: countParameters(lines, symbol.startLine, symbol.name, language),
			complexity,
			nesting,
		});
	}

	const classes: ClassMetrics[] = [];
	for (const symbol of classSymbols) {
		const endLine = symbol.endLine > symbol.startLine ? symbol.endLine : inferEndLine(lines, symbol.startLine, language);
		if (!endLine) {
			continue;
		}
		const methods = symbols.filter(member => member.parent === symbol.name && member.startLine > symbol.startLine && member.startLine <= endLine && ['method', 'function'].includes(normalizeSymbolKind(member.kind))).length;
		classes.push({ name: symbol.name, line: symbol.startLine, endLine, codeLines: codeBetween(symbol.startLine, endLine), methods });
	}
	return { path: filePath, language, codeLines: prefix[lines.length], fanOut, functions, classes };
}

// ---------------------------------------------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------------------------------------------

function severityOf(value: number, threshold: number): 'high' | 'medium' {
	return value >= threshold * HIGH_SEVERITY_FACTOR ? 'high' : 'medium';
}

function memberName(item: { name: string; parent?: string }): string {
	return item.parent ? `${item.parent}.${item.name}` : item.name;
}

function largestMembers(metrics: FileMetrics, within?: { line: number; endLine: number }): string {
	const items = metrics.functions
		.filter(fn => !within || (fn.line > within.line && fn.endLine <= within.endLine))
		.sort((a, b) => b.codeLines - a.codeLines)
		.slice(0, 3)
		.map(fn => `${memberName(fn)} (${fn.codeLines})`);
	return items.length > 0 ? ` Largest: ${items.join(', ')}.` : '';
}

/** Every metric above its threshold, with a one-line suggestion. Stable keys let a later measurement be compared. */
export function findingsFor(metrics: FileMetrics, fanIn = 0): Array<QualityFinding & { key: string }> {
	const out: Array<QualityFinding & { key: string }> = [];
	const add = (finding: Omit<QualityFinding, 'severity'> & { key: string }): void => {
		out.push({ ...finding, severity: severityOf(finding.value, finding.threshold) });
	};
	for (const fn of metrics.functions) {
		const symbol = memberName(fn);
		const base = { path: metrics.path, line: fn.line, endLine: fn.endLine, symbol };
		const maxParameters = fn.name === 'constructor' || fn.name === '__init__' ? CONSTRUCTOR_PARAMETERS : FUNCTION_PARAMETERS;
		if (fn.codeLines > FUNCTION_CODE_LINES) {
			add({ ...base, key: `${symbol}#function-length`, metric: 'function-length', value: fn.codeLines, threshold: FUNCTION_CODE_LINES, suggestion: `split by responsibility: pull the distinct steps of ${symbol} into named helpers and keep it as the outline.` });
		}
		if (fn.parameters > maxParameters) {
			add({ ...base, key: `${symbol}#parameters`, metric: 'parameters', value: fn.parameters, threshold: maxParameters, suggestion: 'group related parameters into one options object or type.' });
		}
		if (fn.complexity > FUNCTION_COMPLEXITY) {
			add({ ...base, key: `${symbol}#complexity`, metric: 'complexity', value: fn.complexity, threshold: FUNCTION_COMPLEXITY, suggestion: 'use early returns and extract each branch into a helper, or replace the if-chain with a lookup table.' });
		}
		if (fn.nesting > NESTING_DEPTH) {
			add({ ...base, key: `${symbol}#nesting`, metric: 'nesting', value: fn.nesting, threshold: NESTING_DEPTH, suggestion: 'invert conditions into guard clauses and extract the innermost block.' });
		}
	}
	for (const cls of metrics.classes) {
		const base = { path: metrics.path, line: cls.line, endLine: cls.endLine, symbol: cls.name };
		if (cls.methods > CLASS_METHODS) {
			add({ ...base, key: `${cls.name}#class-methods`, metric: 'class-methods', value: cls.methods, threshold: CLASS_METHODS, suggestion: `split by responsibility: group the methods of ${cls.name} that share state into separate classes.${largestMembers(metrics, cls)}` });
		}
		if (cls.codeLines > CLASS_CODE_LINES) {
			add({ ...base, key: `${cls.name}#class-lines`, metric: 'class-lines', value: cls.codeLines, threshold: CLASS_CODE_LINES, suggestion: `split by responsibility: move a cohesive part of ${cls.name} into its own class or module.${largestMembers(metrics, cls)}` });
		}
	}
	const fileBase = { path: metrics.path, line: 1, endLine: metrics.codeLines, symbol: '(file)' };
	if (metrics.codeLines > FILE_CODE_LINES) {
		add({ ...fileBase, key: '#file-lines', metric: 'file-lines', value: metrics.codeLines, threshold: FILE_CODE_LINES, suggestion: `split by responsibility: move cohesive groups of functions into their own modules.${largestMembers(metrics)}` });
	}
	if (metrics.fanOut > FILE_FAN_OUT) {
		add({ ...fileBase, key: '#fan-out', metric: 'fan-out', value: metrics.fanOut, threshold: FILE_FAN_OUT, suggestion: 'this file touches many modules: move unrelated logic out, or put related imports behind one facade.' });
	}
	if (fanIn > FILE_FAN_IN) {
		add({ ...fileBase, key: '#fan-in', metric: 'fan-in', value: fanIn, threshold: FILE_FAN_IN, suggestion: 'many files depend on this one: keep its API small and stable, and do not add unrelated exports to it.' });
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Baseline (the BEFORE state)
// ---------------------------------------------------------------------------------------------------------------

interface BaselineEntry {
	hash: string;
	/** Finding key -> value, for every metric that was over its threshold when measured. */
	values: Map<string, number>;
}

/** Earlier measurements, one per file and content hash. In memory; a new session starts empty. */
export class QualityBaseline {
	private readonly entries = new Map<string, BaselineEntry>();

	get(filePath: string): BaselineEntry | undefined {
		return this.entries.get(filePath);
	}

	set(filePath: string, hash: string, values: Map<string, number>): void {
		this.entries.set(filePath, { hash, values });
	}

	has(filePath: string): boolean {
		return this.entries.has(filePath);
	}

	clear(): void {
		this.entries.clear();
	}

	get size(): number {
		return this.entries.size;
	}
}

const baselines = new Map<string, QualityBaseline>();

/** The shared baseline of a workspace root (one per root and session). */
export function qualityBaselineFor(root: string): QualityBaseline {
	let baseline = baselines.get(root);
	if (!baseline) {
		baseline = new QualityBaseline();
		baselines.set(root, baseline);
	}
	return baseline;
}

// ---------------------------------------------------------------------------------------------------------------
// Running a check
// ---------------------------------------------------------------------------------------------------------------

export interface QualityContext {
	reader: IndexReader;
	root: string;
	baseline?: QualityBaseline;
	/** Source text of a workspace-relative path. Defaults to reading under `root`. */
	readFile?: (relativePath: string) => string | undefined;
}

export interface QualityReport {
	findings: QualityFinding[];
	/** Findings beyond `limit` that were not returned. */
	omitted: number;
	filesMeasured: number;
	/** Files that had an earlier measurement, so only regressions were reported for them. */
	filesCompared: number;
	/** Files left out and why (generated, test, vendored, unreadable), at most a few. */
	skipped: Array<{ path: string; reason: string }>;
	truncatedFiles: number;
}

function readUnderRoot(root: string, relativePath: string): string | undefined {
	return readWorkspaceFile(root, relativePath, MAX_FILE_CHARS);
}

interface FileFacts {
	language: string;
	symbols: SymbolInput[];
	fanOut: number;
}

/** Symbols and imports from the index when it holds this exact text, else from a fresh extraction (new or edited file). */
async function factsFor(ctx: QualityContext, filePath: string, content: string, hash: string): Promise<FileFacts> {
	const row = ctx.reader.rows<{ content_hash: string; language: string }>('SELECT content_hash, language FROM files WHERE path = ?', filePath)[0];
	if (row && row.content_hash === hash) {
		const symbols = ctx.reader.rows<{ name: string; kind: string; start_line: number; end_line: number; parent: string; signature: string }>(
			`SELECT name, kind, start_line, end_line, parent, signature FROM symbols WHERE path = ? AND kind NOT IN ('component-ref', 'env-key', 'relation', 'table', 'endpoint') ORDER BY start_line`,
			filePath,
		).map(item => ({ name: item.name, kind: item.kind, startLine: item.start_line, endLine: item.end_line, parent: item.parent, signature: item.signature }));
		const fanOut = ctx.reader.rows<{ n: number }>(`SELECT COUNT(DISTINCT imported) AS n FROM imports WHERE path = ? AND kind <> 'reexport'`, filePath)[0]?.n ?? 0;
		return { language: row.language, symbols, fanOut };
	}
	const extracted = await extractFileAsync(filePath, content);
	return {
		language: extracted.language,
		symbols: extracted.symbols.map(item => ({ name: item.name, kind: item.kind, startLine: item.startLine, endLine: item.endLine, parent: item.parent, signature: item.signature })),
		fanOut: new Set(extracted.imports.filter(item => item.kind !== 'reexport').map(item => item.imported)).size,
	};
}

function fanInOf(ctx: QualityContext, filePath: string): number {
	const importers = ctx.reader.rows<{ path: string }>(`SELECT DISTINCT path FROM imports WHERE resolved = ? AND path <> ? AND kind <> 'reexport'`, filePath, filePath);
	return importers.filter(item => isJudgeablePath(item.path)).length;
}

/** Index files under a path: the file itself, or every file in the folder, newest first. */
function filesUnder(ctx: QualityContext, target: string): Array<{ path: string; language: string }> {
	const clean = normalizePathText(target).replace(/\/+$/, '');
	if (!clean || clean === '.') {
		return ctx.reader.rows<{ path: string; language: string }>('SELECT path, language FROM files ORDER BY mtime_ms DESC, path');
	}
	const exact = ctx.reader.rows<{ path: string; language: string }>('SELECT path, language FROM files WHERE path = ?', clean);
	if (exact.length > 0) {
		return exact;
	}
	const like = `${clean.replace(/[\\%_]/g, match => `\\${match}`)}/%`;
	return ctx.reader.rows<{ path: string; language: string }>(`SELECT path, language FROM files WHERE path LIKE ? ESCAPE '\\' ORDER BY mtime_ms DESC, path`, like);
}

export interface QualityOptions {
	/** Files or folders (workspace-relative). Empty or `['.']` means the whole workspace, newest files first. */
	paths: readonly string[];
	/** Maximum findings returned. */
	limit?: number;
	/**
	 * `regressions` (default): files with an earlier measurement report only what got worse; files without one report
	 * everything over a threshold. `all`: ignore earlier measurements.
	 */
	mode?: 'regressions' | 'all';
	/** Record this measurement as the new BEFORE state for later comparisons. Default true for files with no earlier one. */
	record?: 'missing' | 'always' | 'never';
	/**
	 * What to report for a file that has no earlier measurement, where "what the edit made worse" is unknowable:
	 * `all` (default), only `high` severity findings, or `none`.
	 */
	unmeasured?: 'all' | 'high' | 'none';
}

function isRegression(finding: QualityFinding & { key: string }, before: Map<string, number>): boolean {
	const earlier = before.get(finding.key);
	if (earlier === undefined) {
		finding.introduced = true;
		return true;
	}
	const growth = finding.metric === 'function-length' || finding.metric === 'class-lines' || finding.metric === 'file-lines' ? LENGTH_NOISE : 1;
	if (finding.value >= earlier + growth) {
		finding.before = earlier;
		return true;
	}
	return false;
}

/** Measure files and report what is over a threshold; with an earlier measurement, only what an edit made worse. */
export async function checkQuality(ctx: QualityContext, options: QualityOptions): Promise<QualityReport> {
	const baseline = ctx.baseline ?? qualityBaselineFor(ctx.root);
	const mode = options.mode ?? 'regressions';
	const record = options.record ?? 'missing';
	const limit = options.limit ?? DEFAULT_FINDING_LIMIT;
	const read = ctx.readFile ?? ((relative: string) => readUnderRoot(ctx.root, relative));
	const unmeasured = options.unmeasured ?? 'all';
	const targets = options.paths.length > 0 ? options.paths : ['.'];
	const candidates = new Map<string, string>();
	for (const target of targets) {
		const found = filesUnder(ctx, target);
		for (const file of found) {
			candidates.set(file.path, file.language);
		}
		// A file created by the edit is not in the index yet; it is still worth measuring.
		const clean = normalizePathText(target);
		if (found.length === 0 && clean && clean !== '.' && read(clean) !== undefined) {
			candidates.set(clean, languageOf(clean));
		}
	}
	const all = [...candidates.entries()];
	const chosen = all.slice(0, MAX_FILES_PER_SCAN);
	const findings: QualityFinding[] = [];
	const skipped: Array<{ path: string; reason: string }> = [];
	let filesMeasured = 0;
	let filesCompared = 0;
	for (const [filePath, indexedLanguage] of chosen) {
		if (!isJudgeablePath(filePath, indexedLanguage)) {
			if (skipped.length < 5) {
				skipped.push({ path: filePath, reason: 'generated, vendored, test, declaration or non-code file' });
			}
			continue;
		}
		const content = read(filePath);
		if (content === undefined) {
			if (skipped.length < 5) {
				skipped.push({ path: filePath, reason: 'not readable on disk' });
			}
			continue;
		}
		const generated = generatedReason(filePath, content);
		if (generated) {
			if (skipped.length < 5) {
				skipped.push({ path: filePath, reason: generated });
			}
			continue;
		}
		const hash = contentHash(content);
		const facts = await factsFor(ctx, filePath, content, hash);
		const metrics = measureFile(filePath, content, facts.language || indexedLanguage, facts.symbols, facts.fanOut);
		const current = findingsFor(metrics, fanInOf(ctx, filePath));
		filesMeasured++;
		const earlier = baseline.get(filePath);
		const values = new Map(current.map(finding => [finding.key, finding.value] as const));
		if (mode === 'regressions' && earlier && earlier.hash !== hash) {
			filesCompared++;
			// Fan-in is changed by other files, not by editing this one, so it never counts as a regression of the edit.
			findings.push(...current.filter(finding => finding.metric !== 'fan-in' && isRegression(finding, earlier.values)));
		} else if (mode === 'regressions' && earlier && earlier.hash === hash) {
			// Unchanged since it was measured: nothing an edit made worse.
			filesCompared++;
		} else {
			const visible = unmeasured === 'none' && mode === 'regressions' && !earlier ? [] : unmeasured === 'high' && mode === 'regressions' && !earlier ? current.filter(finding => finding.severity === 'high') : current;
			findings.push(...visible);
		}
		if (record === 'always' || (record === 'missing' && !earlier)) {
			baseline.set(filePath, hash, values);
		}
	}
	findings.sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high') || b.value / b.threshold - a.value / a.threshold || a.path.localeCompare(b.path) || a.line - b.line);
	const stripKey = (finding: QualityFinding & { key?: string }): QualityFinding => {
		const { key: _key, ...rest } = finding;
		return rest;
	};
	return {
		findings: findings.slice(0, limit).map(stripKey),
		omitted: Math.max(0, findings.length - limit),
		filesMeasured,
		filesCompared,
		skipped,
		truncatedFiles: Math.max(0, all.length - chosen.length),
	};
}

/** Take the BEFORE measurement of files so a later `checkQuality` reports only what the edit made worse. */
export async function captureQualityBaseline(ctx: QualityContext, paths: readonly string[]): Promise<number> {
	const report = await checkQuality(ctx, { paths, mode: 'all', record: 'always', limit: 0 });
	return report.filesMeasured;
}

/**
 * The finish-gate entry point: given the files an edit changed, return what the edit made worse (or, for files that
 * were never measured before, what is over a threshold). Quiet by construction: an empty list means nothing to fix.
 */
export async function qualityGate(ctx: QualityContext, changedPaths: readonly string[], limit = 8): Promise<QualityReport> {
	return checkQuality(ctx, { paths: changedPaths, mode: 'regressions', record: 'never', limit, unmeasured: 'high' });
}
