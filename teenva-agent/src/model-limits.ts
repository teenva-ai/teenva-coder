/**
 * The model window and token caps come from the server (`GET /api/v1/agent-tools/model-limits`, no sign-in),
 * so the editor's numbers cannot drift from what the backend runs. A user setting can lower the window.
 */

export interface ModelLimits {
	contextWindow: number;
	maxInputTokens: number;
	maxOutputTokens: number;
	maxConcurrent?: number;
	queueRunning?: number;
	queueWaiting?: number;
}

/** Used when the server cannot be reached. Same as the backend defaults. */
export const DEFAULT_MODEL_LIMITS: ModelLimits = { contextWindow: 65_536, maxInputTokens: 49_000, maxOutputTokens: 16_000 };
const MIN_INPUT_TOKENS = 4_096;

/** `https://host/api/v1/chat/completions` -> `https://host/api/v1/agent-tools/model-limits`. */
export function modelLimitsUrl(chatCompletionsUrl: string): string | undefined {
	const match = chatCompletionsUrl.trim().match(/^(.*?)\/chat\/completions\/?$/);
	return match ? `${match[1]}/agent-tools/model-limits` : undefined;
}

function whole(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parseModelLimits(json: unknown): ModelLimits | undefined {
	if (!json || typeof json !== 'object') {
		return undefined;
	}
	const record = json as Record<string, unknown>;
	const contextWindow = whole(record.context_window);
	const maxInputTokens = whole(record.max_input_tokens);
	const maxOutputTokens = whole(record.max_output_tokens);
	if (!contextWindow || !maxInputTokens || !maxOutputTokens) {
		return undefined;
	}
	const wholeOrZero = (value: unknown): number | undefined =>
		typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
	const limits: ModelLimits = { contextWindow, maxInputTokens, maxOutputTokens };
	const maxConcurrent = whole(record.max_concurrent);
	const queueRunning = wholeOrZero(record.queue_running);
	const queueWaiting = wholeOrZero(record.queue_waiting);
	if (maxConcurrent !== undefined) {
		limits.maxConcurrent = maxConcurrent;
	}
	if (queueRunning !== undefined) {
		limits.queueRunning = queueRunning;
	}
	if (queueWaiting !== undefined) {
		limits.queueWaiting = queueWaiting;
	}
	return limits;
}

export async function fetchModelLimits(chatCompletionsUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 4_000): Promise<ModelLimits | undefined> {
	const url = modelLimitsUrl(chatCompletionsUrl);
	if (!url) {
		return undefined;
	}
	try {
		const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
		return response.ok ? parseModelLimits(await response.json()) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The limits to use. `windowOverride` is the `teenva.agent.contextWindow` setting: 0 or unset means follow the
 * server. A positive value caps the window (it cannot raise it above what the server runs), and the input
 * budget is that window minus the output cap.
 */
export function resolveModelLimits(server: ModelLimits | undefined, windowOverride?: number): ModelLimits {
	const base = server ?? DEFAULT_MODEL_LIMITS;
	if (!windowOverride || !(windowOverride > 0)) {
		return base;
	}
	if (windowOverride >= base.contextWindow) {
		return base;
	}
	const contextWindow = Math.floor(windowOverride);
	return {
		contextWindow,
		maxOutputTokens: base.maxOutputTokens,
		maxInputTokens: Math.max(MIN_INPUT_TOKENS, Math.min(base.maxInputTokens, contextWindow - base.maxOutputTokens)),
	};
}
