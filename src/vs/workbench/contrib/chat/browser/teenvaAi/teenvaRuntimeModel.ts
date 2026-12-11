/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { ILanguageModelsConfigurationService, ILanguageModelsProviderGroup } from '../../common/languageModelsConfiguration.js';
import { TEENVA_BUILTIN_URL, TEENVA_VENDOR } from '../../common/teenvaAi.js';

export const TEENVA_RESOLVE_RUNTIME_MODEL_COMMAND = 'teenva.ai.resolveRuntimeModel';

/** Plain data the chat extension hands to `createChatCompletionsModel`. */
export interface ITeenvaRuntimeModel {
	readonly url: string;
	readonly modelId: string;
	readonly apiKey?: string;
	readonly vision: boolean;
	readonly maxInputTokens: number;
	readonly maxOutputTokens: number;
}

class TeenvaResolveRuntimeModelAction extends Action2 {
	constructor() {
		super({
			id: TEENVA_RESOLVE_RUNTIME_MODEL_COMMAND,
			title: 'Resolve Teenva Runtime Model',
			f1: false,
		});
	}

	override async run(accessor: ServicesAccessor, requestedModelId?: string): Promise<ITeenvaRuntimeModel | undefined> {
		const languageModelsService = accessor.get(ILanguageModelsService);
		const configuration = accessor.get(ILanguageModelsConfigurationService);
		const requested = typeof requestedModelId === 'string' ? requestedModelId : '';
		const groups = configuration.getLanguageModelsProviderGroups().filter(group => group.vendor === TEENVA_VENDOR);
		for (const group of groups) {
			for (const model of groupModels(group)) {
				const modelId = typeof model.id === 'string' ? model.id : '';
				if (!modelId || !modelIdMatches(requested, modelId)) {
					continue;
				}
				return toRuntimeModel(languageModelsService, group, model, modelId);
			}
		}
		return undefined;
	}
}

async function toRuntimeModel(languageModelsService: ILanguageModelsService, group: ILanguageModelsProviderGroup, model: Record<string, unknown>, modelId: string): Promise<ITeenvaRuntimeModel> {
	const secret = await languageModelsService.resolveLanguageModelsProviderGroupApiKey(TEENVA_VENDOR, group.name);
	const literal = typeof group.apiKey === 'string' && !group.apiKey.startsWith('${input:') ? group.apiKey : undefined;
	const apiKey = secret || literal || undefined;
	return {
		url: typeof model.url === 'string' && model.url ? model.url : TEENVA_BUILTIN_URL,
		modelId,
		apiKey,
		vision: model.vision === true,
		maxInputTokens: positiveNumber(model.maxInputTokens, 131_072),
		maxOutputTokens: positiveNumber(model.maxOutputTokens, 16_000),
	};
}

function modelIdMatches(requested: string, configured: string): boolean {
	if (!requested) {
		return configured === 'teenva-ai';
	}
	if (requested === configured) {
		return true;
	}
	const slash = requested.lastIndexOf('/');
	return slash >= 0 && requested.slice(slash + 1) === configured;
}

function groupModels(group: ILanguageModelsProviderGroup): Record<string, unknown>[] {
	const models = group['models'];
	if (!Array.isArray(models)) {
		return [];
	}
	const records: Record<string, unknown>[] = [];
	for (const model of models) {
		if (model && typeof model === 'object' && !Array.isArray(model)) {
			records.push(model as Record<string, unknown>);
		}
	}
	return records;
}

function positiveNumber(value: unknown, fallback: number): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

registerAction2(TeenvaResolveRuntimeModelAction);
