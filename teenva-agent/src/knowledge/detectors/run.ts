/**
 * Detector runner (K4b). Reads the compiled `detectors.items` of the knowledge pack (through `KnowledgeService.detectors()`)
 * and finds the constructs they describe in the text of a file.
 *
 * It is the TypeScript twin of `backend/knowledge/tools/detectors.py`: same normalisation, same scopes, same limits,
 * same glob syntax. A test runs both over the fixtures and over real files and compares the findings. Change one only
 * together with the other (and with `PACK-FORMAT.md`, section 12).
 */

import { createHash } from 'node:crypto';
import type { KnowledgeDetector, KnowledgeSeverity } from '../api.ts';

export const MAX_PER_DETECTOR = 5;
export const MAX_FILE_CHARS = 512 * 1024;
export const MAX_LINE_CHARS = 2000;

export interface DetectorFinding {
	id: string;
	rules: string[];
	severity: KnowledgeSeverity;
	line: number;
	message: string;
	snippet: string;
}

// ---------------------------------------------------------------------------------------------------------------
// text normalisation, globs, regexes (must match detectors.py)
// ---------------------------------------------------------------------------------------------------------------

const LINE_BREAKS = /\r\n|\r|\u2028|\u2029/g;
/** JavaScript's `\s` also matches these; Python's ASCII `\s` does not. Replaced one for one so offsets stay. */
const EXOTIC_SPACE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/g;

export function normalizeText(text: string): string {
	return text.replace(LINE_BREAKS, '\n').replace(EXOTIC_SPACE, ' ');
}

/** Line-scope detectors skip lines that only hold a comment or a doctest (`# x`, `// x`, `/* x`, ` * x`, `>>> x`). */
const COMMENT_LINE = /^\s*(?:#(?:\s|$)|\/\/|\/\*|\*(?:\s|\/|$)|>>>(?!>))/;

/** A Python line that opens a triple-quoted string as a statement (a docstring); its lines are documentation, not code. */
const DOCSTRING_OPEN = /^\s*[rRuUbB]{0,2}("""|''')/;

const REGEX_SPECIAL = new Set('.^$+{}()|[]\\');
const globCache = new Map<string, RegExp>();

/** `**\/` is zero or more directories, `**` anything, `*` anything but `/`, `?` one character but `/`. */
export function globToRegExp(pattern: string): RegExp {
	let cached = globCache.get(pattern);
	if (cached) {
		return cached;
	}
	let out = '^';
	let i = 0;
	while (i < pattern.length) {
		const c = pattern[i];
		if (c === '*') {
			if (pattern.startsWith('**/', i)) {
				out += '(?:.*/)?';
				i += 3;
				continue;
			}
			if (pattern.startsWith('**', i)) {
				out += '.*';
				i += 2;
				continue;
			}
			out += '[^/]*';
		} else if (c === '?') {
			out += '[^/]';
		} else if (REGEX_SPECIAL.has(c)) {
			out += `\\${c}`;
		} else {
			out += c;
		}
		i++;
	}
	cached = new RegExp(`${out}$`);
	globCache.set(pattern, cached);
	return cached;
}

export function normalizePath(filePath: string): string {
	let p = filePath.replace(/\\/g, '/');
	while (p.startsWith('./')) {
		p = p.slice(2);
	}
	return p;
}

export function globMatch(pattern: string, filePath: string): boolean {
	return globToRegExp(pattern).test(normalizePath(filePath));
}

export function detectorSelects(detector: KnowledgeDetector, filePath: string): boolean {
	const p = normalizePath(filePath);
	if (!detector.globs.some(glob => globToRegExp(glob).test(p))) {
		return false;
	}
	return !(detector.exclude ?? []).some(glob => globToRegExp(glob).test(p));
}

const regexCache = new Map<string, RegExp | null>();

/** Compiled regex for a detector, or null when its pattern is invalid in this engine (the detector is then skipped). */
function regexFor(detector: KnowledgeDetector): RegExp | null {
	const flags = `g${(detector.flags ?? '').replace(/[^im]/g, '')}`;
	const key = `${flags}\u0000${detector.pattern}`;
	let cached = regexCache.get(key);
	if (cached === undefined) {
		try {
			cached = new RegExp(detector.pattern, flags);
		} catch {
			cached = null;
		}
		regexCache.set(key, cached);
	}
	if (cached) {
		cached.lastIndex = 0;
	}
	return cached;
}

function countNewlines(text: string, end: number): number {
	let n = 0;
	for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1)) {
		n++;
	}
	return n;
}

/** Findings `[line, snippet]` of one detector in `text` (no glob check). */
export function scanText(detector: KnowledgeDetector, rawText: string, limit = MAX_PER_DETECTOR, python = false): Array<[number, string]> {
	const regex = regexFor(detector);
	if (!regex) {
		return [];
	}
	const text = normalizeText(rawText);
	const found: Array<[number, string]> = [];
	const lines = text.split('\n');
	if ((detector.scope ?? 'line') === 'line') {
		let closer = '';
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index];
			if (closer) {
				if (line.includes(closer)) {
					closer = '';
				}
				continue;
			}
			if (python) {
				const opened = DOCSTRING_OPEN.exec(line);
				if (opened) {
					if (!line.slice(opened[0].length).includes(opened[1])) {
						closer = opened[1];
					}
					continue;
				}
			}
			if (line.length > MAX_LINE_CHARS || COMMENT_LINE.test(line)) {
				continue;
			}
			regex.lastIndex = 0;
			if (regex.test(line)) {
				found.push([index + 1, line.trim().slice(0, 160)]);
				if (found.length >= limit) {
					break;
				}
			}
		}
		return found;
	}
	for (const match of text.matchAll(regex)) {
		const number = countNewlines(text, match.index ?? 0) + 1;
		if (found.length > 0 && found[found.length - 1][0] === number) {
			continue;
		}
		found.push([number, lines[number - 1].trim().slice(0, 160)]);
		if (found.length >= limit) {
			break;
		}
	}
	return found;
}

/** Findings for one file, ordered by line then detector id. */
export function scanFile(detectors: readonly KnowledgeDetector[], filePath: string, text: string): DetectorFinding[] {
	if (text.length > MAX_FILE_CHARS || text.includes('\0')) {
		return [];
	}
	const out: DetectorFinding[] = [];
	for (const detector of detectors) {
		if (!detectorSelects(detector, filePath)) {
			continue;
		}
		for (const [line, snippet] of scanText(detector, text, MAX_PER_DETECTOR, /\.pyi?$/.test(filePath))) {
			out.push({ id: detector.id, rules: detector.rules, severity: detector.severity, line, message: detector.message, snippet });
		}
	}
	out.sort((a, b) => a.line - b.line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return out;
}

/** Problems of the fixtures of every detector that has them (empty list when all behave). */
export function fixtureProblems(detectors: readonly KnowledgeDetector[]): string[] {
	const problems: string[] = [];
	for (const detector of detectors) {
		for (const [kind, expect] of [['pos', true], ['neg', false]] as const) {
			(detector.fixtures?.[kind] ?? []).forEach((snippet, index) => {
				const hit = scanText(detector, snippet).length > 0;
				if (hit !== expect) {
					problems.push(`${detector.id}: ${expect ? 'positive' : 'negative'} fixture ${index + 1} ${expect ? 'does not match' : 'matches'}`);
				}
			});
		}
	}
	return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// per-session runner: only new findings, only changed files
// ---------------------------------------------------------------------------------------------------------------

export interface DetectorSessionOptions {
	/** Most files scanned per session; a runaway loop cannot make this expensive. Default 400. */
	maxScans?: number;
	/** Most findings put into one tool result. Default 3. */
	maxPerResult?: number;
}

export interface DetectorReport {
	/** Findings that were not there before this scan of the file. */
	fresh: DetectorFinding[];
	/** One line per fresh finding, ready for a tool result. Empty when nothing is new. */
	text: string;
}

function findingKey(finding: DetectorFinding): string {
	return `${finding.id}\u0000${finding.snippet}`;
}

/**
 * Remembers what each file looked like to the detectors, so a tool result mentions only findings the model's edit
 * introduced (an old `except: pass` in a file the model merely touched is not blamed on it).
 *
 *  - `baseline(file, text)`: the first time a file is seen (a read), whatever it already contains is the baseline;
 *  - `check(file, text)`: after an edit, report the findings that are neither baseline nor already present at the last scan.
 *    A file first seen through `check` (a file the model created) has an empty baseline. A finding that was fixed and comes
 *    back is reported again.
 *
 * Scanning the same content twice costs nothing (hash), and the number of scans per session is capped.
 */
export class DetectorSession {
	private readonly base = new Map<string, Set<string>>();
	private readonly present = new Map<string, Set<string>>();
	private readonly hashes = new Map<string, string>();
	private readonly open = new Map<string, DetectorFinding[]>();
	private scans = 0;
	private readonly options: Required<DetectorSessionOptions>;
	private readonly detectors: () => readonly KnowledgeDetector[];

	constructor(detectors: () => readonly KnowledgeDetector[], options: DetectorSessionOptions = {}) {
		this.detectors = detectors;
		this.options = { maxScans: options.maxScans ?? 400, maxPerResult: options.maxPerResult ?? 3 };
	}

	get active(): boolean {
		return this.detectors().length > 0;
	}

	/** True when at least one detector applies to this path (cheap; decides whether the file is worth reading). */
	wants(filePath: string): boolean {
		return this.detectors().some(detector => detectorSelects(detector, filePath));
	}

	private scan(filePath: string, text: string): DetectorFinding[] | undefined {
		const detectors = this.detectors();
		if (detectors.length === 0 || this.scans >= this.options.maxScans) {
			return undefined;
		}
		const hash = createHash('sha1').update(text).digest('hex');
		if (this.hashes.get(filePath) === hash) {
			return undefined;
		}
		this.hashes.set(filePath, hash);
		this.scans++;
		return scanFile(detectors, filePath, text);
	}

	/** Records the findings already present in a file the model read for the first time, without reporting them. */
	baseline(filePath: string, text: string): void {
		if (this.present.has(filePath)) {
			return;
		}
		const found = this.scan(filePath, text);
		if (!found) {
			return;
		}
		const keys = new Set(found.map(findingKey));
		this.base.set(filePath, keys);
		this.present.set(filePath, new Set(keys));
	}

	/** Scans the file after an edit and returns the findings that are new. */
	check(filePath: string, text: string): DetectorReport {
		const found = this.scan(filePath, text);
		if (!found) {
			return { fresh: [], text: '' };
		}
		const base = this.base.get(filePath) ?? new Set<string>();
		const before = this.present.get(filePath) ?? new Set<string>();
		const fresh = found.filter(finding => !base.has(findingKey(finding)) && !before.has(findingKey(finding)));
		this.present.set(filePath, new Set(found.map(findingKey)));
		this.open.set(filePath, found.filter(finding => !base.has(findingKey(finding))));
		return { fresh, text: formatFindings(filePath, fresh, this.options.maxPerResult) };
	}

	/** Findings an edit introduced and that were still there at the last scan of each file, in file order. */
	introduced(): Array<{ file: string; finding: DetectorFinding }> {
		const out: Array<{ file: string; finding: DetectorFinding }> = [];
		for (const [file, findings] of this.open) {
			for (const finding of findings) {
				out.push({ file, finding });
			}
		}
		return out;
	}

	toJSON(): { base: Record<string, string[]>; present: Record<string, string[]>; introduced: Record<string, DetectorFinding[]> } {
		const keys = (map: Map<string, Set<string>>): Record<string, string[]> => Object.fromEntries([...map].map(([file, set]) => [file, [...set]]));
		return { base: keys(this.base), present: keys(this.present), introduced: Object.fromEntries(this.open) };
	}

	restore(data: unknown): void {
		if (!data || typeof data !== 'object') {
			return;
		}
		const record = data as { base?: Record<string, unknown>; present?: Record<string, unknown>; introduced?: Record<string, unknown> };
		const load = (source: Record<string, unknown> | undefined, target: Map<string, Set<string>>): void => {
			for (const [file, values] of Object.entries(source ?? {})) {
				if (Array.isArray(values)) {
					target.set(file, new Set(values.filter((key): key is string => typeof key === 'string')));
				}
			}
		};
		load(record.base, this.base);
		load(record.present, this.present);
		for (const [file, findings] of Object.entries(record.introduced ?? {})) {
			if (Array.isArray(findings)) {
				this.open.set(file, findings.filter(isFinding));
			}
		}
	}
}

function isFinding(value: unknown): value is DetectorFinding {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const finding = value as Record<string, unknown>;
	return typeof finding.id === 'string' && typeof finding.line === 'number' && typeof finding.message === 'string'
		&& typeof finding.snippet === 'string' && Array.isArray(finding.rules) && typeof finding.severity === 'string';
}

/** `Knowledge check, <file>:<line> [SEC-INJ-001] message` lines, at most `max`, then a count of the rest. */
export function formatFindings(filePath: string, findings: readonly DetectorFinding[], max = 3): string {
	if (findings.length === 0) {
		return '';
	}
	const lines = findings.slice(0, max).map(finding => `Knowledge check: ${filePath}:${finding.line} [${finding.rules[0]}] ${finding.message}`);
	if (findings.length > max) {
		lines.push(`Knowledge check: ${findings.length - max} more finding(s) in ${filePath}.`);
	}
	return lines.join('\n');
}
