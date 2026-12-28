import { CHARS_PER_TOKEN, estimateTokens } from '../code-index/context-pack.ts';
import { asRecord, mergeRanges, num, numbered, rangeText, span, str, type LineRange } from './text.ts';
import { contextAbove, findSymbol, focusOf, outlineOf, selectParts, usedImports, type FileTree, type Focus, type Selection } from './tree.ts';

export const READ_TOKENS = 1_500;
export const STEP_READ_TOKENS = 6_000;
export const SMALL_FILE_LINES = 60;
export const NARROW_RANGE_LINES = 80;
/** Below this a read only gets the outline. */
const OUTLINE_ONLY_TOKENS = 300;

export interface ReadRequest {
	start?: number;
	end?: number;
	symbol?: string;
	focus?: string;
	full: boolean;
}

export function readRequest(input: unknown): ReadRequest {
	const record = asRecord(input);
	const offset = num(record.offset);
	const limit = num(record.limit);
	const start = num(record.startLine) ?? offset;
	const end = num(record.endLine) ?? (limit !== undefined ? (offset ?? 1) + limit - 1 : undefined);
	return {
		start,
		end,
		symbol: str(record.symbol),
		focus: str(record.focus),
		full: record.full === true || record.full === 'true',
	};
}

export interface FocusedRead {
	text: string;
	ranges: LineRange[];
	focused: boolean;
}

/** The lines the call asked for, inside the file. */
export function askedRange(request: ReadRequest, lineCount: number): LineRange {
	const start = Math.min(Math.max(1, Math.floor(request.start ?? 1)), lineCount);
	const end = Math.min(lineCount, Math.max(start, Math.floor(request.end ?? lineCount)));
	return [start, end];
}

/** True when the call names an exact place and should be answered as asked. */
export function isExactRead(request: ReadRequest, lineCount: number): boolean {
	if (request.full) {
		return true;
	}
	if (request.symbol || request.focus) {
		return false;
	}
	if (lineCount < SMALL_FILE_LINES) {
		return true;
	}
	if (request.start !== undefined && request.start > 1) {
		return true;
	}
	const [start, end] = askedRange(request, lineCount);
	return request.end !== undefined && end - start + 1 < NARROW_RANGE_LINES && end < lineCount;
}

/** Shares the step's read budget over the reads of that step. */
export function readShare(readsInStep: number, rank = 0): number {
	if (readsInStep <= 1) {
		return READ_TOKENS;
	}
	const even = STEP_READ_TOKENS / readsInStep;
	// The first reads of a step get a little more than the later ones.
	const weight = readsInStep > 4 ? Math.max(0.4, 1.4 - rank * (0.8 / (readsInStep - 1))) : 1;
	return Math.floor(Math.min(READ_TOKENS, even * weight));
}

function linesFor(tree: FileTree, tokens: number): number {
	const sample = tree.lines.slice(0, 200);
	const average = sample.reduce((sum, line) => sum + line.length + 6, 0) / Math.max(1, sample.length);
	return Math.max(12, Math.floor(tokens * CHARS_PER_TOKEN / Math.max(20, average)));
}

export function renderSelection(tree: FileTree, parts: readonly Selection[], footer = true): FocusedRead {
	const ordered = [...parts].sort((a, b) => a.range[0] - b.range[0]);
	const ranges = mergeRanges(ordered.map(part => part.range));
	const out: string[] = [`${tree.path} (${tree.lines.length} lines)`];
	const imports = usedImports(tree, ranges);
	if (imports) {
		out.push(`imports: ${imports}`);
	}
	for (const part of ordered) {
		for (const context of part.context) {
			out.push(`in ${context}`);
		}
		const name = part.node.kind === 'lines' || part.node.kind === 'file' ? '' : ` ${part.node.name}`;
		out.push(`L${part.range[0]}-L${part.range[1]}${name}`);
		out.push(numbered(tree.lines, part.range[0], part.range[1]));
	}
	const outline = outlineOf(tree, ranges);
	if (outline) {
		out.push(`outline: ${outline}`);
	}
	if (footer) {
		out.push('(more: read_file with symbol, a line range, or full)');
	}
	return { text: out.join('\n'), ranges, focused: true };
}

export function outlineOnly(tree: FileTree): FocusedRead {
	const outline = outlineOf(tree, [], 40) || tree.lines.slice(0, 5).join('\n');
	return { text: `${tree.path} (${tree.lines.length} lines)\noutline: ${outline}\n(read a part with symbol or a line range)`, ranges: [], focused: true };
}

/**
 * The focused answer to a read, or undefined when the read should be answered as asked.
 */
export function focusRead(tree: FileTree, request: ReadRequest, taskQuery: string, options: { tokens?: number; anchors?: readonly number[]; skip?: readonly LineRange[] } = {}): FocusedRead | undefined {
	const count = tree.lines.length;
	if (count === 0 || isExactRead(request, count)) {
		return undefined;
	}
	// Unknown file types are read as before.
	if (!tree.structured && !request.focus && !options.anchors?.length) {
		return undefined;
	}
	const tokens = options.tokens ?? READ_TOKENS;
	if (request.symbol) {
		const found = findSymbol(tree, request.symbol);
		if (found) {
			const max = linesFor(tree, Math.max(tokens, READ_TOKENS));
			const end = Math.min(found.end, found.start + max - 1);
			const read = renderSelection(tree, [{ node: found, range: [found.start, end], context: contextAbove(found) }]);
			return end < found.end ? { ...read, text: `${read.text}\n(${found.name} continues to L${found.end})` } : read;
		}
	}
	if (tokens < OUTLINE_ONLY_TOKENS) {
		return outlineOnly(tree);
	}
	const focus: Focus = focusOf([request.symbol, request.focus, request.focus ? '' : taskQuery].filter(Boolean).join('\n'), options.anchors);
	if (focus.terms.length === 0 && focus.names.length === 0 && !focus.anchors?.length) {
		return undefined;
	}
	const max = linesFor(tree, tokens);
	const parts = selectParts(tree, focus, max, options.skip);
	if (parts.length === 0) {
		return undefined;
	}
	const shown = parts.reduce((sum, part) => sum + part.range[1] - part.range[0] + 1, 0);
	const [start, end] = askedRange(request, count);
	// Showing nearly the whole range in pieces saves nothing.
	if (!options.skip?.length && !request.symbol && !request.focus && shown >= (end - start + 1) * 0.8) {
		return undefined;
	}
	return renderSelection(tree, parts);
}

export function savedTokens(original: string, shown: string): number {
	return Math.max(0, estimateTokens(original) - estimateTokens(shown));
}

export function changedView(tree: FileTree, range: LineRange): FocusedRead {
	const start = Math.max(1, range[0] - 3);
	const end = Math.min(tree.lines.length, range[1] + 3, start + 119);
	return {
		text: `${tree.path} changed since you last read it. Changed lines ${rangeText([range])}:\n${numbered(tree.lines, start, end)}`,
		ranges: [[start, end]],
		focused: true,
	};
}

export function wholeView(tree: FileTree, [start, end]: LineRange): string {
	return span(tree.lines, start, end);
}
