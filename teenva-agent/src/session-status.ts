/**
 * What the editor shows about the current session: a status-bar line (context fill, decode speed)
 * and warnings when time to first token or prompt size regress against the session's own history.
 * Pure functions over the lines of `.teenva/sessions/<id>.metrics.jsonl`, so they are tested without the editor.
 */

import type { MetricsLine } from './turn-timing.ts';

export interface SessionStatus {
	/** Prompt tokens of the latest request, as the provider counted them. */
	promptTokens?: number;
	/** The context window used for the fill. */
	windowTokens: number;
	/** 0 to 1, absent when no prompt size was reported. */
	fill?: number;
	tokensPerSec?: number;
	ttftMs?: number;
	/** Plain-language warnings, most important first. Empty when nothing regressed. */
	warnings: string[];
	/** Short text for the status bar. */
	text: string;
	/** Longer text for its tooltip. */
	tooltip: string;
}

const MIN_HISTORY = 4;
const SLOW_TTFT_MS = 3_000;
const TTFT_REGRESSION = 2;
const PROMPT_REGRESSION = 1.5;
const FILL_WARNING = 0.8;

export function compactCount(value: number): string {
	if (value >= 1_000_000) {
		return `${(value / 1_000_000).toFixed(1)}M`;
	}
	return value >= 1_000 ? `${Math.round(value / 1_000)}k` : `${Math.round(value)}`;
}

function median(values: number[]): number | undefined {
	if (values.length === 0) {
		return undefined;
	}
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function numbers(lines: readonly MetricsLine[], pick: (line: MetricsLine) => number | undefined): number[] {
	return lines.map(pick).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
}

/** The status of the session after its latest turn. `windowTokens` is the model's context window. */
export function sessionStatus(lines: readonly MetricsLine[], windowTokens: number): SessionStatus {
	const latest = [...lines].reverse().find(line => line.promptTokens !== undefined || line.ttftMs !== undefined || line.tokensPerSec !== undefined);
	const previous = latest ? lines.slice(0, lines.lastIndexOf(latest)) : [];
	const warnings: string[] = [];

	const promptTokens = latest?.promptTokens;
	const fill = promptTokens !== undefined && windowTokens > 0 ? Math.min(1, promptTokens / windowTokens) : undefined;
	if (fill !== undefined && fill >= FILL_WARNING) {
		warnings.push(`The prompt fills ${Math.round(fill * 100)}% of the context window. Compaction is near.`);
	}

	const ttftHistory = numbers(previous, line => line.ttftMs);
	const baselineTtft = median(ttftHistory);
	if (latest?.ttftMs !== undefined && baselineTtft !== undefined && ttftHistory.length >= MIN_HISTORY
		&& latest.ttftMs > SLOW_TTFT_MS && latest.ttftMs > baselineTtft * TTFT_REGRESSION) {
		warnings.push(`Time to first token was ${(latest.ttftMs / 1000).toFixed(1)}s, ${(latest.ttftMs / baselineTtft).toFixed(1)}x this session's median.`);
	}

	const promptHistory = numbers(previous, line => line.promptTokens);
	const baselinePrompt = median(promptHistory);
	if (promptTokens !== undefined && baselinePrompt !== undefined && promptHistory.length >= MIN_HISTORY
		&& promptTokens > baselinePrompt * PROMPT_REGRESSION && promptTokens > 20_000) {
		warnings.push(`The prompt grew to ${compactCount(promptTokens)} tokens, ${(promptTokens / baselinePrompt).toFixed(1)}x this session's median.`);
	}

	const parts: string[] = [];
	if (promptTokens !== undefined) {
		parts.push(`${compactCount(promptTokens)}/${compactCount(windowTokens)}`);
	}
	if (latest?.tokensPerSec !== undefined) {
		parts.push(`${Math.round(latest.tokensPerSec)} tok/s`);
	}
	const text = parts.length > 0 ? parts.join(' · ') : 'no turns yet';
	const tooltip = [
		promptTokens !== undefined ? `Context: ${promptTokens.toLocaleString('en-US')} of ${windowTokens.toLocaleString('en-US')} tokens (${Math.round((fill ?? 0) * 100)}%)` : 'Context: not reported yet',
		latest?.tokensPerSec !== undefined ? `Decode speed: ${latest.tokensPerSec.toFixed(1)} tokens/s` : undefined,
		latest?.ttftMs !== undefined ? `Time to first token: ${(latest.ttftMs / 1000).toFixed(1)}s` : undefined,
		latest?.cachedTokens !== undefined && promptTokens ? `Cached: ${Math.round((latest.cachedTokens / promptTokens) * 100)}% of the prompt` : undefined,
		...warnings.map(warning => `Warning: ${warning}`),
	].filter((line): line is string => line !== undefined).join('\n');

	return { promptTokens, windowTokens, fill, tokensPerSec: latest?.tokensPerSec, ttftMs: latest?.ttftMs, warnings, text, tooltip };
}
