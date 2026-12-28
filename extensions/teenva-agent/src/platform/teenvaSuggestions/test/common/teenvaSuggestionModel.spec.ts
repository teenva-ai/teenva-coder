/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, suite, test } from 'vitest';
import { completionsBaseUrl, toSuggestionModel } from '../../common/teenvaSuggestionModel';

suite('teenva suggestion model', () => {

	test('finds the completions address next to the chat address', () => {
		expect([
			'https://ai-api.teenvaai.in/api/v1/chat/completions',
			'http://127.0.0.1:8080/api/chat/completions',
			'https://api.openai.com/v1/chat/completions',
			'not an address',
		].map(completionsBaseUrl)).toEqual([
			'https://ai-api.teenvaai.in/api/v1/code-suggestions',
			'http://127.0.0.1:8080/api/v1/code-suggestions',
			undefined,
			undefined,
		]);
	});

	test('needs an address, a model and an API key', () => {
		const url = 'https://ai-api.teenvaai.in/api/v1/chat/completions';
		expect(toSuggestionModel({ url, modelId: 'teenva-ai', apiKey: 'key' })).toEqual({
			modelId: 'teenva-ai', apiKey: 'key', chatUrl: url, completionsBaseUrl: 'https://ai-api.teenvaai.in/api/v1/code-suggestions',
		});
		expect(toSuggestionModel({ url, modelId: 'teenva-ai' })).toBeUndefined();
		expect(toSuggestionModel(undefined)).toBeUndefined();
	});
});
