/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { LanguageModelChat } from 'vscode';
import { lm, workspace } from 'vscode';
import { IEndpointProvider } from '../../../platform/endpoint/common/endpointProvider';
import { IChatEndpoint } from '../../../platform/networking/common/networking';

const TEENVA_VENDOR = 'customendpoint';
const TEENVA_BUILTIN_MODEL_ID = 'teenva-ai';
const UTILITY_MODEL_IDS = new Set(['copilot-utility', 'copilot-utility-small', 'auto']);

/**
 * Prefer the model the user selected for chat (picker / default / Teenva),
 * not the Copilot utility alias — that alias fails for BYOK-only Teenva setups.
 *
 * @param preferredModelId Optional model id from the current chat request's picker selection.
 */
export async function resolvePreferredChatEndpoint(
	endpointProvider: IEndpointProvider,
	preferredModelId?: string,
): Promise<IChatEndpoint> {
	const candidates = [
		...(preferredModelId?.trim() ? [preferredModelId.trim()] : []),
		...preferredChatModelIds(),
	];
	for (const candidate of [...new Set(candidates)]) {
		const model = await findLanguageModel(candidate);
		if (model) {
			return endpointProvider.getChatEndpoint(model);
		}
	}

	const teenvaModels = await safeSelectChatModels({ vendor: TEENVA_VENDOR });
	const teenva = teenvaModels.find(model => model.id === TEENVA_BUILTIN_MODEL_ID) ?? teenvaModels[0];
	if (teenva) {
		return endpointProvider.getChatEndpoint(teenva);
	}

	const all = await safeSelectChatModels({});
	const usable = all.find(model => !UTILITY_MODEL_IDS.has(model.id));
	if (usable) {
		return endpointProvider.getChatEndpoint(usable);
	}

	// Last resort for Copilot-token environments.
	return endpointProvider.getChatEndpoint('copilot-utility-small');
}

function preferredChatModelIds(): string[] {
	const ids: string[] = [];
	const configured = configuredChatModelId();
	if (configured) {
		ids.push(configured);
	}
	const utilitySmall = configuredChatSetting('utilitySmallModel');
	if (utilitySmall) {
		ids.push(utilitySmall);
	}
	ids.push(TEENVA_BUILTIN_MODEL_ID);
	return [...new Set(ids)];
}

function configuredChatModelId(): string | undefined {
	const trimmed = configuredChatSetting('defaultModel');
	if (!trimmed || trimmed.toLowerCase() === 'auto') {
		return undefined;
	}
	return trimmed;
}

function configuredChatSetting(key: string): string | undefined {
	const value = workspace.getConfiguration('chat').get<unknown>(key);
	if (typeof value !== 'string') {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed || undefined;
}

async function findLanguageModel(modelId: string): Promise<LanguageModelChat | undefined> {
	const selectors: Array<{ id?: string; vendor?: string; family?: string }> = [{ id: modelId }];
	const slash = modelId.indexOf('/');
	const colon = modelId.indexOf(':');
	const separator = slash > 0 ? slash : colon;
	if (separator > 0 && separator < modelId.length - 1) {
		selectors.push({
			vendor: modelId.slice(0, separator),
			id: modelId.slice(separator + 1),
		});
	}
	selectors.push({ family: modelId });

	for (const selector of selectors) {
		const models = await safeSelectChatModels(selector);
		const picked = pickLanguageModel(models, modelId);
		if (picked) {
			return picked;
		}
	}
	return undefined;
}

async function safeSelectChatModels(selector: { id?: string; vendor?: string; family?: string }): Promise<readonly LanguageModelChat[]> {
	try {
		return await lm.selectChatModels(selector);
	} catch {
		return [];
	}
}

function pickLanguageModel(models: readonly LanguageModelChat[], modelId: string): LanguageModelChat | undefined {
	if (models.length === 0) {
		return undefined;
	}
	const exact = models.filter(model =>
		model.id === modelId
		|| `${model.vendor}/${model.id}` === modelId
		|| `${model.vendor}:${model.id}` === modelId
	);
	if (exact.length === 1) {
		return exact[0];
	}
	return models.length === 1 ? models[0] : undefined;
}
