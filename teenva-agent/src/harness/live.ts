import { createChatCompletionsModel } from '../chat-completions.ts';
import type { AgentModel, RunOptions } from '../types.ts';

export interface LiveHarnessConfig {
	url: string;
	apiKey?: string;
	modelId: string;
	temperature?: number;
	promptAddendum?: string;
}

/** Reads TEENVA_HARNESS_URL / _KEY / _MODEL. Undefined when the live runner is not configured. */
export function liveHarnessConfig(env: NodeJS.ProcessEnv = process.env): LiveHarnessConfig | undefined {
	const enabled = env.TEENVA_HARNESS_LIVE === '1' || env.TEENVA_HARNESS_LIVE?.toLowerCase() === 'true';
	const url = env.TEENVA_HARNESS_URL?.trim();
	if (!enabled || !url) {
		return undefined;
	}
	return {
		url: url.endsWith('/chat/completions') ? url : `${url.replace(/\/$/, '')}/chat/completions`,
		apiKey: env.TEENVA_HARNESS_KEY?.trim() || undefined,
		modelId: env.TEENVA_HARNESS_MODEL?.trim() || 'teenva-ai',
		temperature: harnessTemperature(env.TEENVA_HARNESS_TEMPERATURE),
		promptAddendum: env.TEENVA_HARNESS_ADDENDUM?.trim() || undefined,
	};
}

export function liveHarnessModel(config: LiveHarnessConfig, fetchImpl?: typeof fetch): AgentModel {
	return createChatCompletionsModel({
		url: config.url,
		modelId: config.modelId,
		apiKey: config.apiKey,
		vision: false,
		maxInputTokens: 49_000,
		maxOutputTokens: 16_000,
		temperature: config.temperature,
		promptAddendum: config.promptAddendum,
		repoId: process.env.TEENVA_HARNESS_REPO_ID?.trim() || undefined,
		experienceLessons: process.env.TEENVA_HARNESS_LESSONS?.trim() || undefined,
		fetchImpl,
	});
}

/** TEENVA_HARNESS_REPLAY=1 replays the model's reasoning. TEENVA_HARNESS_REASONING is `flow`, `on` or `off`. Unset keeps the default. */
export function liveReasoningOptions(env: NodeJS.ProcessEnv = process.env): Pick<RunOptions, 'replayReasoning' | 'reasoning'> {
	const reasoning = env.TEENVA_HARNESS_REASONING?.trim().toLowerCase();
	return {
		...(env.TEENVA_HARNESS_REPLAY === '1' ? { replayReasoning: true } : {}),
		...(reasoning === 'flow' || reasoning === 'on' || reasoning === 'off' ? { reasoning } : {}),
	};
}

/** Like the editor, send temperature 0 unless TEENVA_HARNESS_TEMPERATURE says otherwise. `none` omits it. */
function harnessTemperature(value: string | undefined): number | undefined {
	const text = value?.trim().toLowerCase();
	if (!text) {
		return 0;
	}
	if (text === 'none') {
		return undefined;
	}
	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : 0;
}
