import type { CodeIndexHit } from './store.ts';

/**
 * Context packer: turns ranked index hits into one token-budgeted block of real source for the model.
 *
 * Pure on purpose. The host supplies `readSpan` (source text for a line range) and optionally `outline`
 * (symbol signatures of a file), so this module needs no file system, no editor and no network, and runs the
 * same for any model and any index (lexical, symbol, graph, or neural lanes).
 *
 * Output layout:
 *   ### path            one header per file, best file first, snippets in line order
 *   -- L10-L40 symbol   one line per snippet, with `(reason)` when the hit was reached indirectly
 *   10| source line     real lines with line numbers
 *   ... N lines omitted explicit marker where a long span was cut (never mid-line)
 *   ## Related files (signatures only)   files that did not fit, one signature line each
 */

/** Characters per token used everywhere in the pipeline. Conservative for code. */
export const CHARS_PER_TOKEN = 3.5;

export function estimateTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export interface OutlineLine {
	startLine: number;
	/** One line of declaration text, for example `export function parseConfig(text: string): Config`. */
	text: string;
}

export interface PackOptions {
	/** Hard cap on the estimated tokens of the returned text. 0 or less returns an empty block. */
	tokenBudget: number;
	/** Source text of lines `start..end` (1-based, inclusive), joined with newlines. May return fewer lines near the end of the file. */
	readSpan: (path: string, start: number, end: number) => string | undefined;
	/** Declarations of a file, used for the signatures-only section. Optional. */
	outline?: (path: string) => readonly OutlineLine[] | undefined;
	/** Longest snippet shown before it is cut around the match. Default 80. */
	maxSnippetLines?: number;
	/** Most files listed in the signatures-only section. Default 8. */
	maxSignatureFiles?: number;
}

export interface PackedSnippet {
	path: string;
	/** Span the snippet covers (after merging overlaps), whether or not all of it is shown. */
	startLine: number;
	endLine: number;
	/** Lines that were actually printed, as inclusive ranges. */
	shown: Array<[number, number]>;
	symbol: string;
	reason?: string;
	/** Printed source, without line numbers. */
	text: string;
	omittedLines: number;
}

export interface PackResult {
	text: string;
	/** Estimated tokens of `text`; never above the budget. */
	tokens: number;
	snippets: PackedSnippet[];
	/** Files shown with source, best first, with the shown line ranges. Mirrors the backend `context.files` field. */
	files: Array<{ path: string; ranges: Array<[number, number]>; reason?: string }>;
	/** Files listed in the signatures-only section. */
	signatureFiles: string[];
	/** True when any span was cut or any hit did not fit. */
	truncated: boolean;
}

const MIN_SNIPPET_CHARS = 160;
const SIGNATURE_RESERVE = 0.12;
const SNIPPET_BUDGET_SHARE = 0.4;
const MAX_SPAN_LINES = 400;
const SYMBOL_WINDOW = 40;
const PATH_WINDOW = 30;
const REF_BEFORE = 3;
const REF_AFTER = 8;
const MERGE_GAP = 2;
const OUTLINE_LINES = 6;
const SIGNATURE_WIDTH = 160;

interface Span {
	hit: CodeIndexHit;
	rank: number;
	start: number;
	end: number;
	indirect: boolean;
	reason?: string;
}

interface Merged {
	path: string;
	start: number;
	end: number;
	rank: number;
	focus: number;
	symbol: string;
	indirect: boolean;
	reason?: string;
	members: Span[];
}

/** The line span a hit stands for, or undefined when only a signature can be shown for it. */
function spanOf(hit: CodeIndexHit): { start: number; end: number } | undefined {
	const start = Math.max(1, Math.floor(hit.startLine) || 1);
	if (hit.endLine !== undefined && hit.endLine >= start) {
		return { start, end: Math.min(hit.endLine, start + MAX_SPAN_LINES - 1) };
	}
	switch (hit.lane) {
		case 'graph':
		case 'related':
			// Their startLine is an import line, not code in this file.
			return undefined;
		case 'path':
			return { start, end: start + PATH_WINDOW - 1 };
		case 'ref':
			return { start: Math.max(1, start - REF_BEFORE), end: start + REF_AFTER };
		default: {
			const lines = hit.text.split('\n').length;
			if (lines > 1) {
				return { start, end: start + Math.min(lines, MAX_SPAN_LINES) - 1 };
			}
			return { start, end: start + SYMBOL_WINDOW - 1 };
		}
	}
}

function isIndirect(hit: CodeIndexHit): boolean {
	return hit.lane === 'parent' || hit.lane === 'related' || hit.reason !== undefined;
}

function reasonOf(hit: CodeIndexHit): string | undefined {
	if (hit.reason) {
		return hit.reason;
	}
	if (hit.lane === 'parent') {
		return `enclosing body of ${hit.symbol}`;
	}
	if (hit.lane === 'related') {
		return hit.text ? hit.text.split('\n')[0].slice(0, 100) : 'related file';
	}
	return undefined;
}

/** Group by file, sort by line, merge spans that overlap or nearly touch. Rank is the best of the merged hits. */
function mergeSpans(spans: readonly Span[]): Merged[] {
	const byPath = new Map<string, Span[]>();
	for (const span of spans) {
		const list = byPath.get(span.hit.path);
		if (list) {
			list.push(span);
		} else {
			byPath.set(span.hit.path, [span]);
		}
	}
	const merged: Merged[] = [];
	for (const [path, list] of byPath) {
		list.sort((a, b) => a.start - b.start || a.end - b.end);
		let current: Merged | undefined;
		for (const span of list) {
			if (current && span.start <= current.end + MERGE_GAP) {
				current.end = Math.max(current.end, span.end);
				current.members.push(span);
			} else {
				current = { path, start: span.start, end: span.end, rank: span.rank, focus: span.start, symbol: span.hit.symbol, indirect: span.indirect, members: [span] };
				merged.push(current);
			}
		}
	}
	for (const item of merged) {
		// A merged span is "direct" when anything inside it matched directly. The best direct member decides focus and label.
		const direct = item.members.filter(member => !member.indirect);
		const pool = direct.length > 0 ? direct : item.members;
		const best = pool.reduce((a, b) => (b.rank < a.rank ? b : a));
		item.rank = Math.min(...item.members.map(member => member.rank));
		item.focus = Math.min(Math.max(best.hit.startLine, item.start), item.end);
		item.symbol = best.hit.symbol;
		item.indirect = direct.length === 0;
		item.reason = item.indirect ? best.reason : undefined;
	}
	return merged;
}

function lineCost(lineNumber: number, width: number, line: string): number {
	return width + 2 + line.length + 1;
}

function omitMarker(count: number): string {
	return `   ... ${count} line${count === 1 ? '' : 's'} omitted`;
}

interface Rendered {
	text: string;
	rawText: string;
	shown: Array<[number, number]>;
	omitted: number;
}

/**
 * Print lines with numbers, cut around `focus` when they do not fit `allowChars`.
 * Whole lines only. Returns undefined when not even the focus line fits.
 */
function renderLines(lines: readonly string[], firstLine: number, focus: number, allowChars: number, maxLines: number): Rendered | undefined {
	const width = String(firstLine + lines.length - 1).length;
	const print = (index: number) => `${String(firstLine + index).padStart(width)}| ${lines[index]}`;
	const cost = (index: number) => lineCost(firstLine + index, width, lines[index]);
	const total = lines.reduce((sum, _line, index) => sum + cost(index), 0);
	if (lines.length <= maxLines && total <= allowChars) {
		return { text: lines.map((_, index) => print(index)).join('\n'), rawText: lines.join('\n'), shown: [[firstLine, firstLine + lines.length - 1]], omitted: 0 };
	}
	const focusIndex = Math.min(Math.max(focus - firstLine, 0), lines.length - 1);
	const markerCost = omitMarker(99999).length + 1;
	// Room for the markers a cut needs and for the declaration line when the window starts below it.
	const room = allowChars - 2 * markerCost - (focusIndex > 0 ? cost(0) : 0);
	let lo = focusIndex;
	let hi = focusIndex;
	let used = cost(focusIndex);
	if (used > room) {
		return undefined;
	}
	let shownCount = 1;
	let turn = 0;
	// Two lines after the match for every one before it: what follows a match is usually its body.
	while (shownCount < maxLines) {
		const order: Array<'after' | 'before'> = turn % 3 === 0 ? ['before', 'after'] : ['after', 'before'];
		turn++;
		let grew = false;
		for (const side of order) {
			const next = side === 'after' ? hi + 1 : lo - 1;
			if (next < 0 || next >= lines.length || used + cost(next) > room) {
				continue;
			}
			used += cost(next);
			if (side === 'after') {
				hi = next;
			} else {
				lo = next;
			}
			shownCount++;
			grew = true;
			break;
		}
		if (!grew) {
			break;
		}
	}
	const parts: string[] = [];
	const raw: string[] = [];
	const shown: Array<[number, number]> = [];
	let omitted = 0;
	if (lo > 0) {
		parts.push(print(0));
		raw.push(lines[0]);
		if (lo > 1) {
			parts.push(omitMarker(lo - 1));
			omitted += lo - 1;
			shown.push([firstLine, firstLine]);
		}
	}
	for (let index = lo; index <= hi; index++) {
		parts.push(print(index));
		raw.push(lines[index]);
	}
	shown.push(lo <= 1 ? [firstLine, firstLine + hi] : [firstLine + lo, firstLine + hi]);
	if (hi < lines.length - 1) {
		parts.push(omitMarker(lines.length - 1 - hi));
		omitted += lines.length - 1 - hi;
	}
	return { text: parts.join('\n'), rawText: raw.join('\n'), shown, omitted };
}

function trimSignature(text: string): string {
	const line = text.split('\n').find(item => item.trim().length > 0)?.trim() ?? '';
	return line.length > SIGNATURE_WIDTH ? `${line.slice(0, SIGNATURE_WIDTH - 1)}…` : line;
}

function snippetHeader(item: Merged, shownStart: number, shownEnd: number): string {
	const range = shownStart === shownEnd ? `L${shownStart}` : `L${shownStart}-L${shownEnd}`;
	const reason = item.reason ? ` (${item.reason.replace(/\s+/g, ' ').slice(0, 120)})` : '';
	return `-- ${range} ${item.symbol}${reason}`.trimEnd();
}

/** Turn ranked hits into one budgeted text block. `hits` must be best first. */
export function packContext(hits: readonly CodeIndexHit[], options: PackOptions): PackResult {
	const empty: PackResult = { text: '', tokens: 0, snippets: [], files: [], signatureFiles: [], truncated: false };
	const budgetChars = Math.floor(Math.max(0, options.tokenBudget) * CHARS_PER_TOKEN);
	if (budgetChars <= 0 || hits.length === 0) {
		return empty;
	}
	const maxLines = Math.max(4, options.maxSnippetLines ?? 80);
	const maxSignatureFiles = Math.max(0, options.maxSignatureFiles ?? 8);

	const spans: Span[] = [];
	const bodyless: Array<{ hit: CodeIndexHit; rank: number }> = [];
	hits.forEach((hit, rank) => {
		const span = spanOf(hit);
		if (!span) {
			bodyless.push({ hit, rank });
			return;
		}
		spans.push({ hit, rank, start: span.start, end: span.end, indirect: isIndirect(hit), reason: reasonOf(hit) });
	});

	const merged = mergeSpans(spans).sort((a, b) => a.rank - b.rank || a.start - b.start);
	const signatureReserve = Math.floor(budgetChars * SIGNATURE_RESERVE);
	let remaining = budgetChars - signatureReserve;
	const perSnippetCap = Math.max(MIN_SNIPPET_CHARS * 4, Math.floor(budgetChars * SNIPPET_BUDGET_SHARE));
	const placed = new Map<string, Array<{ merged: Merged; rendered: Rendered; header: string }>>();
	const fileRank = new Map<string, number>();
	const notPlaced: Array<{ hit: CodeIndexHit; rank: number }> = [...bodyless];
	let truncated = false;

	for (const item of merged) {
		const source = options.readSpan(item.path, item.start, item.end);
		const text = source ?? fallbackText(item);
		if (text === undefined || text.trim().length === 0) {
			notPlaced.push({ hit: item.members[0].hit, rank: item.rank });
			continue;
		}
		const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(line => line.replace(/\s+$/, ''));
		const end = item.start + lines.length - 1;
		const fileHeader = placed.has(item.path) ? 0 : `### ${item.path}\n`.length;
		const header = snippetHeader({ ...item, end }, item.start, end);
		const allow = Math.min(perSnippetCap, remaining - fileHeader - header.length - 2);
		if (allow < MIN_SNIPPET_CHARS) {
			notPlaced.push({ hit: item.members[0].hit, rank: item.rank });
			truncated = true;
			continue;
		}
		const rendered = renderLines(lines, item.start, item.focus, allow, maxLines);
		if (!rendered) {
			notPlaced.push({ hit: item.members[0].hit, rank: item.rank });
			truncated = true;
			continue;
		}
		if (rendered.omitted > 0) {
			truncated = true;
		}
		const shownStart = rendered.shown[0][0];
		const shownEnd = rendered.shown[rendered.shown.length - 1][1];
		const finalHeader = snippetHeader({ ...item, end }, shownStart, shownEnd);
		const cost = fileHeader + finalHeader.length + 1 + rendered.text.length + 1;
		if (cost > remaining) {
			notPlaced.push({ hit: item.members[0].hit, rank: item.rank });
			truncated = true;
			continue;
		}
		remaining -= cost;
		const list = placed.get(item.path) ?? [];
		list.push({ merged: { ...item, end }, rendered, header: finalHeader });
		placed.set(item.path, list);
		fileRank.set(item.path, Math.min(fileRank.get(item.path) ?? Infinity, item.rank));
	}

	const files = [...placed.keys()].sort((a, b) => (fileRank.get(a) ?? 0) - (fileRank.get(b) ?? 0));
	const blocks: string[] = [];
	const snippets: PackedSnippet[] = [];
	const fileSummaries: PackResult['files'] = [];
	for (const file of files) {
		const list = (placed.get(file) ?? []).sort((a, b) => a.merged.start - b.merged.start);
		const parts = [`### ${file}`];
		const ranges: Array<[number, number]> = [];
		let reason: string | undefined;
		for (const entry of list) {
			parts.push(entry.header, entry.rendered.text);
			ranges.push(...entry.rendered.shown);
			if (entry.merged.reason && !reason) {
				reason = entry.merged.reason;
			}
			snippets.push({
				path: file,
				startLine: entry.merged.start,
				endLine: entry.merged.end,
				shown: entry.rendered.shown,
				symbol: entry.merged.symbol,
				reason: entry.merged.reason,
				text: entry.rendered.rawText,
				omittedLines: entry.rendered.omitted,
			});
		}
		blocks.push(parts.join('\n'));
		fileSummaries.push({ path: file, ranges, ...(reason ? { reason } : {}) });
	}

	// Signatures-only section: every file that has hits but no printed source covering them.
	const covered = (hit: CodeIndexHit) => (placed.get(hit.path) ?? []).some(entry =>
		entry.rendered.shown.some(([from, to]) => hit.startLine >= from && hit.startLine <= to));
	const signatureCandidates = new Map<string, { hit: CodeIndexHit; rank: number }>();
	for (const entry of notPlaced.sort((a, b) => a.rank - b.rank)) {
		if (covered(entry.hit) || placed.has(entry.hit.path) || signatureCandidates.has(entry.hit.path)) {
			continue;
		}
		signatureCandidates.set(entry.hit.path, entry);
	}
	const signatureFiles: string[] = [];
	const signatureBlocks: string[] = [];
	const used = () => blocks.reduce((sum, block) => sum + block.length + 2, 0);
	const title = '## Related files (signatures only)';
	let signatureRoom = budgetChars - used() - title.length - 2;
	for (const { hit } of signatureCandidates.values()) {
		if (signatureFiles.length >= maxSignatureFiles) {
			break;
		}
		const entry = signatureEntry(hit, options);
		if (entry.length + 1 > signatureRoom) {
			truncated = true;
			continue;
		}
		signatureRoom -= entry.length + 1;
		signatureBlocks.push(entry);
		signatureFiles.push(hit.path);
	}
	if (signatureBlocks.length > 0) {
		blocks.push(`${title}\n${signatureBlocks.join('\n')}`);
	}
	if (signatureCandidates.size > signatureFiles.length) {
		truncated = true;
	}

	const text = blocks.join('\n\n');
	if (text.length > budgetChars) {
		// Cannot happen with the accounting above; fail closed rather than overrun the budget.
		return empty;
	}
	return { text, tokens: estimateTokens(text), snippets, files: fileSummaries, signatureFiles, truncated };
}

/** The hit's own chunk text, used only when the host could not read the file and the hit carries real code. */
function fallbackText(item: Merged): string | undefined {
	for (const member of item.members) {
		const hit = member.hit;
		if (hit.startLine === item.start && hit.text.includes('\n')) {
			return hit.text;
		}
	}
	return undefined;
}

function signatureEntry(hit: CodeIndexHit, options: PackOptions): string {
	const reason = reasonOf(hit);
	const head = `- ${hit.path}${reason ? ` (${reason.replace(/\s+/g, ' ').slice(0, 100)})` : ''}`;
	const outline = options.outline?.(hit.path) ?? [];
	const lines: string[] = [];
	if (outline.length > 0) {
		for (const entry of outline.slice(0, OUTLINE_LINES)) {
			lines.push(`    L${entry.startLine} ${trimSignature(entry.text)}`);
		}
		if (outline.length > OUTLINE_LINES) {
			lines.push(`    ... ${outline.length - OUTLINE_LINES} more`);
		}
	} else {
		const source = options.readSpan(hit.path, Math.max(1, hit.startLine), Math.max(1, hit.startLine));
		const signature = source && source.trim() ? trimSignature(source) : hit.symbol;
		if (signature && hit.lane !== 'graph' && hit.lane !== 'related') {
			lines.push(`    L${hit.startLine} ${signature}`);
		}
	}
	return [head, ...lines].join('\n');
}

/** First `maxLines` lines of `text`, cut on a line boundary within `maxChars`, for compact grep-side excerpts. */
export function hitExcerpt(text: string, maxLines: number, maxChars: number): string {
	const out: string[] = [];
	let used = 0;
	for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
		if (out.length >= maxLines) {
			break;
		}
		const trimmed = line.replace(/\s+$/, '');
		if (out.length === 0 && trimmed.trim().length === 0) {
			continue;
		}
		if (used + trimmed.length + 1 > maxChars) {
			break;
		}
		out.push(trimmed);
		used += trimmed.length + 1;
	}
	return out.join('\n');
}
