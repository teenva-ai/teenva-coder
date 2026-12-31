/**
 * Per-turn timing and token fields for the session metrics log, plus a summary that
 * says where a slow task spent its time: many turns, slow turns, a big prompt, or time outside the model.
 */

import path from 'node:path';
import { workspaceSessionsDir } from './workspace-state.ts';

export interface UsageLike {
	prompt_tokens?: number;
	completion_tokens?: number;
	total_tokens?: number;
	prompt_tokens_details?: { cached_tokens?: number };
}

export interface RoundTimingInput {
	/** `Date.now()` when the round began (before tools and prompt build). */
	roundStart: number;
	/** `Date.now()` just before the model request. */
	fetchStart: number;
	/** `Date.now()` when the first token, tool call, or thinking delta arrived. */
	firstTokenAt?: number;
	/** `Date.now()` when the response finished. */
	fetchEnd: number;
	/** `Date.now()` when the previous round's response finished. Absent on the first round. */
	previousFetchEnd?: number;
	usage?: UsageLike;
}

/** All values are whole milliseconds or token counts. A field is absent when it was not measured. */
export interface RoundTimingFields {
	/** Round start to request start: prompt build, retrieval, hooks, and the tool runs rendered into this prompt. */
	preFetchMs: number;
	/** Request start to first token. Large means a slow or cold model, or a big prompt. */
	ttftMs?: number;
	/** First token to the end. Large means long output or slow decoding. */
	decodeMs?: number;
	/** Request start to the end. */
	modelMs: number;
	/** Previous response end to this request start: tool runs, approvals, and prompt build. */
	gapMs?: number;
	promptTokens?: number;
	completionTokens?: number;
	cachedTokens?: number;
	/** Completion tokens per second of decode time. */
	tokensPerSec?: number;
}

export function roundTimingFields(input: RoundTimingInput): RoundTimingFields {
	const fields: RoundTimingFields = {
		preFetchMs: clampMs(input.fetchStart - input.roundStart),
		modelMs: clampMs(input.fetchEnd - input.fetchStart),
	};
	if (input.firstTokenAt !== undefined) {
		fields.ttftMs = clampMs(input.firstTokenAt - input.fetchStart);
		fields.decodeMs = clampMs(input.fetchEnd - input.firstTokenAt);
	}
	if (input.previousFetchEnd !== undefined) {
		fields.gapMs = clampMs(input.fetchStart - input.previousFetchEnd);
	}
	const usage = input.usage;
	if (usage) {
		if (isCount(usage.prompt_tokens)) {
			fields.promptTokens = usage.prompt_tokens;
		}
		if (isCount(usage.completion_tokens)) {
			fields.completionTokens = usage.completion_tokens;
		}
		const cached = usage.prompt_tokens_details?.cached_tokens;
		if (isCount(cached)) {
			fields.cachedTokens = cached;
		}
		if (fields.completionTokens && fields.decodeMs && fields.decodeMs > 0) {
			fields.tokensPerSec = Math.round((fields.completionTokens / fields.decodeMs) * 1000 * 10) / 10;
		}
	}
	return fields;
}

function clampMs(value: number): number {
	return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// ---------------------------------------------------------------------------------------------
// Summary

export type CostKind = 'model' | 'outside_model';

export interface MetricsLine extends Partial<RoundTimingFields> {
	turn?: number;
	model?: string;
	stopReason?: string;
	retryClass?: string;
	toolCounts?: Record<string, number>;
	tokenEstimate?: number;
	providerInputTokens?: number;
	/** Did the last build, type check or `get_errors` pass at this point? `null` when unknown (none ran, or an edit came after). */
	buildOk?: boolean | null;
	buildKind?: string;
	/** What the reasoning flow chose for this step. Absent when the server decided. */
	reasoning?: 'on' | 'off';
	/** Time the independent review of a large change took before this step. */
	reviewMs?: number;
}

export interface MetricsSummary {
	turns: number;
	/** Sum of the measured model time and the measured time outside it. */
	totalMs: number;
	modelMs: number;
	outsideModelMs: number;
	/** Rounds that ended in a retry or nudge, by class (for example verify_nudge). */
	retryCounts: Record<string, number>;
	/** Share of `totalMs` spent waiting on the model, 0 to 1. */
	modelShare: number;
	avgTurnMs: number;
	avgTtftMs?: number;
	avgTokensPerSec?: number;
	avgPromptTokens?: number;
	maxPromptTokens?: number;
	totalCompletionTokens: number;
	/** Cached share of prompt tokens, 0 to 1, when the provider reported it. */
	cacheRate?: number;
	toolCounts: Record<string, number>;
	/** Build state at the end of the session (the last line that carries `buildOk`). Undefined when no line has the field. */
	buildOk?: boolean | null;
	buildKind?: string;
	dominant: CostKind;
	/** Plain-language findings, most important first. */
	findings: string[];
}

const MANY_TURNS = 6;
const SLOW_TTFT_MS = 5_000;
const SLOW_DECODE_TOKENS_PER_SEC = 15;
const BIG_PROMPT_TOKENS = 20_000;
const OUTSIDE_MODEL_SHARE = 0.4;

export function parseMetricsJsonl(text: string): MetricsLine[] {
	const lines: MetricsLine[] = [];
	for (const raw of text.split('\n')) {
		const trimmed = raw.trim();
		if (!trimmed) {
			continue;
		}
		try {
			const value = JSON.parse(trimmed) as unknown;
			if (value && typeof value === 'object' && !Array.isArray(value)) {
				lines.push(value as MetricsLine);
			}
		} catch {
			// A half-written last line is not an error.
		}
	}
	return lines;
}

export function summarizeMetrics(lines: readonly MetricsLine[]): MetricsSummary {
	const turns = lines.length;
	const modelMs = sum(lines.map(line => line.modelMs));
	const gap = sum(lines.map(line => line.gapMs));
	// gapMs already contains the prompt build that follows a tool run, so count preFetchMs only on the first round.
	const outsideModelMs = gap + (lines.length > 0 && lines[0]!.gapMs === undefined ? (lines[0]!.preFetchMs ?? 0) : 0);
	const totalMs = modelMs + outsideModelMs;
	const promptTokens = lines.map(line => line.promptTokens ?? line.providerInputTokens).filter(isCount);
	const ttfts = lines.map(line => line.ttftMs).filter(isCount);
	const rates = lines.map(line => line.tokensPerSec).filter(isCount);
	const cached = sum(lines.map(line => line.cachedTokens));
	const promptTotal = sum(promptTokens);
	const toolCounts: Record<string, number> = {};
	for (const line of lines) {
		for (const [name, count] of Object.entries(line.toolCounts ?? {})) {
			toolCounts[name] = (toolCounts[name] ?? 0) + count;
		}
	}

	const retryCounts: Record<string, number> = {};
	for (const line of lines) {
		if (line.retryClass && line.retryClass !== 'none') {
			retryCounts[line.retryClass] = (retryCounts[line.retryClass] ?? 0) + 1;
		}
	}

	const summary: MetricsSummary = {
		retryCounts,
		turns,
		totalMs,
		modelMs,
		outsideModelMs,
		modelShare: totalMs > 0 ? modelMs / totalMs : 0,
		avgTurnMs: turns > 0 ? Math.round(totalMs / turns) : 0,
		totalCompletionTokens: sum(lines.map(line => line.completionTokens)),
		toolCounts,
		dominant: outsideModelMs > modelMs ? 'outside_model' : 'model',
		findings: [],
	};
	if (ttfts.length > 0) {
		summary.avgTtftMs = Math.round(sum(ttfts) / ttfts.length);
	}
	if (rates.length > 0) {
		summary.avgTokensPerSec = Math.round((sum(rates) / rates.length) * 10) / 10;
	}
	if (promptTokens.length > 0) {
		summary.avgPromptTokens = Math.round(promptTotal / promptTokens.length);
		summary.maxPromptTokens = Math.max(...promptTokens);
	}
	if (promptTotal > 0 && lines.some(line => line.cachedTokens !== undefined)) {
		summary.cacheRate = Math.round((cached / promptTotal) * 100) / 100;
	}
	const lastBuild = [...lines].reverse().find(line => line.buildOk !== undefined);
	if (lastBuild) {
		summary.buildOk = lastBuild.buildOk;
		if (lastBuild.buildKind) {
			summary.buildKind = lastBuild.buildKind;
		}
	}
	summary.findings = findingsFor(summary);
	return summary;
}

function findingsFor(summary: MetricsSummary): string[] {
	const findings: string[] = [];
	if (summary.turns >= MANY_TURNS) {
		findings.push(`${summary.turns} model turns. A small fix should take a few. Look at which tools repeat (${topTools(summary.toolCounts)}).`);
	}
	if (summary.totalMs > 0 && summary.outsideModelMs / summary.totalMs >= OUTSIDE_MODEL_SHARE) {
		findings.push(`${percent(summary.outsideModelMs / summary.totalMs)} of the time is outside the model: tool runs, approvals, and prompt build.`);
	}
	if (summary.avgTtftMs !== undefined && summary.avgTtftMs >= SLOW_TTFT_MS) {
		findings.push(`Average time to first token is ${summary.avgTtftMs} ms. Prompt processing or a cold model dominates each turn.`);
	}
	if (summary.avgPromptTokens !== undefined && summary.avgPromptTokens >= BIG_PROMPT_TOKENS) {
		findings.push(`Average prompt is ${summary.avgPromptTokens} tokens (max ${summary.maxPromptTokens}). Every turn resends it.`);
	}
	if (summary.cacheRate !== undefined && summary.cacheRate < 0.1 && (summary.avgPromptTokens ?? 0) >= BIG_PROMPT_TOKENS / 2) {
		findings.push(`Prefix cache hit rate is ${percent(summary.cacheRate)}. The prompt prefix changes between turns or the server does not cache it.`);
	}
	if (summary.avgTokensPerSec !== undefined && summary.avgTokensPerSec < SLOW_DECODE_TOKENS_PER_SEC) {
		findings.push(`Decoding runs at ${summary.avgTokensPerSec} tokens/s. Long answers and long thinking are slow.`);
	}
	if (summary.buildOk === false) {
		findings.push(`The session ended with a failing ${summary.buildKind ?? 'build'} check.`);
	}
	if (findings.length === 0 && summary.turns > 0) {
		findings.push('No single cause stands out. Compare several sessions.');
	}
	return findings;
}

function topTools(counts: Record<string, number>): string {
	const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
	return top.length === 0 ? 'none recorded' : top.map(([name, count]) => `${name} x${count}`).join(', ');
}

function percent(value: number): string {
	return `${Math.round(value * 100)}%`;
}

function sum(values: ReadonlyArray<number | undefined>): number {
	let total = 0;
	for (const value of values) {
		if (isCount(value)) {
			total += value;
		}
	}
	return total;
}

export function formatMetricsSummary(name: string, summary: MetricsSummary): string {
	const rows = [
		`${name}`,
		`  turns ${summary.turns}, total ${summary.totalMs} ms, avg turn ${summary.avgTurnMs} ms`,
		`  model ${summary.modelMs} ms (${percent(summary.modelShare)}), outside model ${summary.outsideModelMs} ms`,
	];
	if (summary.avgTtftMs !== undefined) {
		rows.push(`  avg time to first token ${summary.avgTtftMs} ms`);
	}
	if (summary.avgTokensPerSec !== undefined) {
		rows.push(`  avg decode ${summary.avgTokensPerSec} tokens/s`);
	}
	if (summary.avgPromptTokens !== undefined) {
		rows.push(`  prompt tokens avg ${summary.avgPromptTokens}, max ${summary.maxPromptTokens}; completion total ${summary.totalCompletionTokens}`);
	}
	if (summary.cacheRate !== undefined) {
		rows.push(`  prefix cache hit ${percent(summary.cacheRate)}`);
	}
	if (summary.buildOk !== undefined) {
		rows.push(`  build at finish: ${summary.buildOk === null ? 'unknown' : summary.buildOk ? 'ok' : 'failed'}${summary.buildKind ? ` (${summary.buildKind})` : ''}`);
	}
	const retries = Object.entries(summary.retryCounts);
	if (retries.length > 0) {
		rows.push(`  retries and nudges: ${retries.map(([name, count]) => `${name} x${count}`).join(', ')}`);
	}
	for (const finding of summary.findings) {
		rows.push(`  - ${finding}`);
	}
	return rows.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Build state (8.7.F2): the `buildOk` and `buildKind` fields of the metrics line, and the live compile rate.

/** What `VerificationTracker.lastBuildStatus()` returns, as far as the metrics line needs it. */
export interface BuildStatusLike {
	ok: boolean | undefined;
	kind: string | undefined;
}

/**
 * Fields for a metrics line. `buildOk` is true or false when the last build-class check is known and fresh, `null` when
 * unknown. No fields at all when `TEENVA_BUILD_TRACKING=0` or the caller has no tracker. No command text is written.
 */
export function buildMetricsFields(
	status: BuildStatusLike | undefined,
	env: Record<string, string | undefined> = process.env,
): { buildOk?: boolean | null; buildKind?: string } {
	if (!status || /^(0|off|false|no)$/i.test((env.TEENVA_BUILD_TRACKING ?? '').trim())) {
		return {};
	}
	const fields: { buildOk?: boolean | null; buildKind?: string } = { buildOk: status.ok === undefined ? null : status.ok };
	if (status.kind) {
		fields.buildKind = status.kind;
	}
	return fields;
}

export interface BuildRate {
	/** Sessions whose last build-class check passed. */
	ok: number;
	failed: number;
	/** Sessions with no known result: no check ran, a stale one, or lines written before the field existed. */
	unknown: number;
	/** ok / (ok + failed). Undefined when no session has a known result. */
	rate?: number;
}

/** Live compile rate over sessions: sessions with `buildOk` true / sessions with a known `buildOk`. */
export function aggregateBuildRate(summaries: ReadonlyArray<Pick<MetricsSummary, 'buildOk'>>): BuildRate {
	let ok = 0;
	let failed = 0;
	let unknown = 0;
	for (const summary of summaries) {
		if (summary.buildOk === true) {
			ok++;
		} else if (summary.buildOk === false) {
			failed++;
		} else {
			unknown++;
		}
	}
	const known = ok + failed;
	return { ok, failed, unknown, ...(known > 0 ? { rate: ok / known } : {}) };
}

export function formatBuildRate(rate: BuildRate): string {
	const known = rate.ok + rate.failed;
	const head = rate.rate === undefined
		? 'live compile rate: n/a (no session with a known build result)'
		: `live compile rate: ${percent(rate.rate)} (${rate.ok}/${known} sessions ended with a passing build or get_errors check)`;
	return `${head}, ${rate.unknown} unknown`;
}

/**
 * Appends one turn line to the session metrics log through the host.
 * Failures are ignored: the metrics file is a measurement aid, not part of the task.
 */
export async function appendMetricsLine(
	host: {
		workspaceRoot: string;
		readFile(path: string): Promise<string>;
		writeFile(path: string, content: string): Promise<void>;
		fileExists?(path: string): Promise<boolean>;
	},
	sessionId: string,
	line: MetricsLine,
): Promise<void> {
	const filePath = path.join(workspaceSessionsDir(host.workspaceRoot), `${sessionId}.metrics.jsonl`);
	const text = `${JSON.stringify(line)}\n`;
	try {
		let prior = '';
		const exists = host.fileExists ? await host.fileExists(filePath) : false;
		if (exists) {
			prior = await host.readFile(filePath);
		}
		await host.writeFile(filePath, `${prior}${text}`);
	} catch {
		// Ignored on purpose.
	}
}
