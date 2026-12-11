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

export function teenvaBuiltinConfiguration(): IStringDictionary<unknown> {
	return {
		apiType: 'chat-completions',
		models: [{
			id: TEENVA_BUILTIN_MODEL_ID,
			name: TEENVA_BUILTIN_GROUP_NAME,
			url: TEENVA_BUILTIN_URL,
			toolCalling: true,
			vision: false,
			maxInputTokens: 128000,
			maxOutputTokens: 16000,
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
