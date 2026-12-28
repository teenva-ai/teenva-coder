import { createHash } from 'node:crypto';
import path from 'node:path';

export type LineRange = [number, number];

const STOP = new Set([
	'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'what', 'where', 'which', 'should', 'would', 'could',
	'have', 'has', 'are', 'was', 'were', 'will', 'can', 'not', 'but', 'you', 'your', 'our', 'its', 'all', 'any', 'also',
	'then', 'than', 'them', 'they', 'there', 'here', 'please', 'make', 'need', 'want', 'use', 'using', 'file', 'files',
	'code', 'function', 'const', 'let', 'var', 'return', 'export', 'import', 'async', 'await', 'true', 'false', 'null',
	'undefined', 'string', 'number', 'boolean', 'void', 'new', 'this', 'self', 'def', 'class', 'type', 'interface',
	'how', 'why', 'who', 'does', 'did', 'about', 'after', 'before', 'each', 'every', 'some', 'only', 'just', 'now',
	'add', 'fix', 'update', 'change', 'check', 'read', 'look', 'see', 'get', 'set', 'src', 'index', 'lib', 'app',
]);

/** `shipOrder` and `ship_order` both give `ship` and `order`. */
export function splitWords(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(word => word.length >= 2);
}

/** A light stem, so `shipments` meets `shipment` and `shipped` meets `ship`. */
export function stem(word: string): string {
	let out = word;
	if (out.length > 4 && out.endsWith('ies')) {
		out = `${out.slice(0, -3)}y`;
	} else if (out.length > 3 && out.endsWith('s') && !out.endsWith('ss')) {
		out = out.slice(0, -1);
	}
	if (out.length > 5 && out.endsWith('ing')) {
		out = out.slice(0, -3);
	} else if (out.length > 4 && out.endsWith('ed')) {
		out = out.slice(0, -2);
	}
	if (out.length > 3 && out.at(-1) === out.at(-2) && !'aeiouls'.includes(out.at(-1)!)) {
		out = out.slice(0, -1);
	}
	return out;
}

/** The meaningful words of a query, stemmed. */
export function queryTerms(text: string, limit = 24): string[] {
	const terms = new Set<string>();
	for (const word of splitWords(text)) {
		if (word.length < 3 || STOP.has(word) || /^\d+$/.test(word)) {
			continue;
		}
		terms.add(stem(word));
		if (terms.size >= limit) {
			break;
		}
	}
	return [...terms];
}

/** Identifier-looking names in a text. */
export function identifiers(text: string): string[] {
	const found = new Set<string>();
	for (const match of text.matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`|\b([a-z]+[A-Z][\w$]*|[A-Z][a-z0-9]+[A-Z][\w$]*|[a-z][a-z0-9]*_[a-z0-9_]+)\b/g)) {
		const name = match[1] ?? match[2];
		if (name && name.length >= 3) {
			found.add(name);
		}
	}
	return [...found];
}

export function hashText(text: string): string {
	return createHash('sha1').update(text).digest('base64');
}

export function splitLines(text: string): string[] {
	const lines = text.split(/\r?\n/);
	if (lines.length > 1 && lines.at(-1) === '') {
		lines.pop();
	}
	return lines;
}

export function span(lines: readonly string[], start: number, end: number): string {
	return lines.slice(Math.max(0, start - 1), Math.max(0, end)).join('\n');
}

export function numbered(lines: readonly string[], start: number, end: number): string {
	const out: string[] = [];
	for (let line = Math.max(1, start); line <= Math.min(lines.length, end); line++) {
		const text = lines[line - 1];
		out.push(`${line}| ${text.length > 400 ? `${text.slice(0, 400)} …` : text}`);
	}
	return out.join('\n');
}

export function mergeRanges(ranges: readonly LineRange[], gap = 0): LineRange[] {
	const sorted = ranges.filter(([a, b]) => b >= a).map(([a, b]) => [a, b] as LineRange).sort((x, y) => x[0] - y[0]);
	const out: LineRange[] = [];
	for (const range of sorted) {
		const last = out.at(-1);
		if (last && range[0] <= last[1] + 1 + gap) {
			last[1] = Math.max(last[1], range[1]);
		} else {
			out.push(range);
		}
	}
	return out;
}

export function covers(ranges: readonly LineRange[], [start, end]: LineRange): boolean {
	return mergeRanges(ranges).some(([a, b]) => a <= start && b >= end);
}

export function overlaps(a: LineRange, b: LineRange): boolean {
	return a[0] <= b[1] && b[0] <= a[1];
}

export function rangeText(ranges: readonly LineRange[]): string {
	return mergeRanges(ranges).map(([a, b]) => a === b ? `L${a}` : `L${a}-${b}`).join(', ');
}

export function clip(text: string, size: number): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > size ? `${flat.slice(0, size - 1)}…` : flat;
}

/** Workspace-relative path with forward slashes, or undefined outside the workspace. */
export function relativePath(root: string, file: string): string | undefined {
	const trimmed = file.trim();
	if (!trimmed || trimmed.includes('\n') || trimmed.includes('\0')) {
		return undefined;
	}
	const absolute = path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(root, trimmed);
	const relative = path.relative(root, absolute);
	if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	return relative.split(path.sep).join('/');
}

export function asRecord(input: unknown): Record<string, unknown> {
	if (typeof input === 'string') {
		try {
			input = JSON.parse(input);
		} catch {
			return {};
		}
	}
	return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

export function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value : undefined;
}

export function num(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The changed middle between two versions of a file, in the lines of the new one. */
export function changedRange(before: readonly string[], after: readonly string[]): LineRange | undefined {
	let head = 0;
	while (head < before.length && head < after.length && before[head] === after[head]) {
		head++;
	}
	if (head === before.length && head === after.length) {
		return undefined;
	}
	let tail = 0;
	while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
		tail++;
	}
	const start = Math.min(head + 1, Math.max(1, after.length));
	const end = Math.max(start, after.length - tail);
	return [start, end];
}

/** Lines of `needle` inside a file. */
export function findLines(lines: readonly string[], needle: string): LineRange | undefined {
	const wanted = needle.replace(/\r\n/g, '\n');
	if (!wanted.trim()) {
		return undefined;
	}
	const text = lines.join('\n');
	const at = text.indexOf(wanted);
	if (at < 0) {
		return undefined;
	}
	const start = text.slice(0, at).split('\n').length;
	return [start, start + wanted.split('\n').length - 1];
}
