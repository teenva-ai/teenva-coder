/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStringDictionary } from '../../../../base/common/collections.js';
import { ILanguageModelsProviderGroup } from './languageModelsConfiguration.js';

/** Stable group name. Do not localize: it is the identity of the built-in provider. */
export const TEENVA_BUILTIN_GROUP_NAME = 'Teenva AI';
export const TEENVA_VENDOR = 'customendpoint';
export const TEENVA_BUILTIN_MODEL_ID = 'teenva-ai';
export const TEENVA_BUILTIN_URL = 'https://ai-api.teenvaai.in/api/v1/chat/completions';

export function isTeenvaBuiltinProviderGroup(vendor: string, name: string): boolean {
	return vendor === TEENVA_VENDOR && name === TEENVA_BUILTIN_GROUP_NAME;
}

/** Window and caps the server runs. Read from `GET .../agent-tools/model-limits` so the editor cannot drift from the backend. */
export interface ITeenvaModelLimits {
	readonly contextWindow: number;
	readonly maxInputTokens: number;
	readonly maxOutputTokens: number;
}

/** Used until the server answers, and when it cannot be reached. Same as the backend defaults. */
export const TEENVA_DEFAULT_LIMITS: ITeenvaModelLimits = { contextWindow: 131072, maxInputTokens: 128000, maxOutputTokens: 16000 };
const TEENVA_MIN_INPUT_TOKENS = 4096;

/** `https://host/api/v1/chat/completions` becomes `https://host/api/v1/agent-tools/model-limits`. */
export function teenvaModelLimitsUrl(chatCompletionsUrl: string): string | undefined {
	const match = /^(.*?)\/chat\/completions\/?$/.exec(chatCompletionsUrl.trim());
	return match ? `${match[1]}/agent-tools/model-limits` : undefined;
}

function wholeNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parseTeenvaModelLimits(json: unknown): ITeenvaModelLimits | undefined {
	if (!json || typeof json !== 'object') {
		return undefined;
	}
	const record = json as Record<string, unknown>;
	const contextWindow = wholeNumber(record['context_window']);
	const maxInputTokens = wholeNumber(record['max_input_tokens']);
	const maxOutputTokens = wholeNumber(record['max_output_tokens']);
	return contextWindow && maxInputTokens && maxOutputTokens ? { contextWindow, maxInputTokens, maxOutputTokens } : undefined;
}

/**
 * The limits to put in the model entry. `windowOverride` is the `teenva.agent.contextWindow` setting:
 * 0 means follow the server; a smaller value caps the window (it cannot raise it), and the input budget
 * becomes that window minus the output cap.
 */
export function resolveTeenvaLimits(server: ITeenvaModelLimits | undefined, windowOverride: number | undefined): ITeenvaModelLimits {
	const base = server ?? TEENVA_DEFAULT_LIMITS;
	if (!windowOverride || !(windowOverride > 0) || windowOverride >= base.contextWindow) {
		return base;
	}
	const contextWindow = Math.floor(windowOverride);
	return {
		contextWindow,
		maxOutputTokens: base.maxOutputTokens,
		maxInputTokens: Math.max(TEENVA_MIN_INPUT_TOKENS, Math.min(base.maxInputTokens, contextWindow - base.maxOutputTokens)),
	};
}

export function teenvaBuiltinConfiguration(limits: ITeenvaModelLimits = TEENVA_DEFAULT_LIMITS): IStringDictionary<unknown> {
	return {
		apiType: 'chat-completions',
		models: [{
			id: TEENVA_BUILTIN_MODEL_ID,
			name: TEENVA_BUILTIN_GROUP_NAME,
			url: TEENVA_BUILTIN_URL,
			toolCalling: true,
			vision: true,
			maxInputTokens: limits.maxInputTokens,
			maxOutputTokens: limits.maxOutputTokens,
		}],
	};
}

export function teenvaBuiltinGroupIsIntact(group: ILanguageModelsProviderGroup): boolean {
	const models = group['models'];
	if (!Array.isArray(models)) {
		return false;
	}
	return models.some(model => {
		if (!model || typeof model !== 'object') {
			return false;
		}
		const entry = model as { id?: unknown; url?: unknown };
		return entry.id === TEENVA_BUILTIN_MODEL_ID && entry.url === TEENVA_BUILTIN_URL;
	});
}
