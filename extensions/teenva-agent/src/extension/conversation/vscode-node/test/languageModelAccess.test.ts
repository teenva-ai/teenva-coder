/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as vscode from 'vscode';
import { IChatMLFetcher } from '../../../../platform/chat/common/chatMLFetcher';
import { ChatFetchResponseType } from '../../../../platform/chat/common/commonTypes';
import { MockChatMLFetcher } from '../../../../platform/chat/test/common/mockChatMLFetcher';
import { IEndpointProvider } from '../../../../platform/endpoint/common/endpointProvider';
import { CustomDataPartMimeTypes } from '../../../../platform/endpoint/common/endpointTypes';
import { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import { IChatEndpoint } from '../../../../platform/networking/common/networking';
import { IResponseDelta } from '../../../../platform/networking/common/fetch';
import { ITestingServicesAccessor } from '../../../../platform/test/node/services';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionTestingServices } from '../../../test/vscode-node/services';
import { CopilotLanguageModelWrapper } from '../languageModelAccess';
import { buildReasoningEffortSchemaProperty, normalizeTokenPrices, pickDefaultReasoningEffort } from '../../common/languageModelAccess';


suite('CopilotLanguageModelWrapper', () => {
	let accessor: ITestingServicesAccessor;
	let instaService: IInstantiationService;

	function createAccessor(vscodeExtensionContext?: IVSCodeExtensionContext) {
		const testingServiceCollection = createExtensionTestingServices();
		testingServiceCollection.define(IChatMLFetcher, new MockChatMLFetcher());

		accessor = testingServiceCollection.createTestingAccessor();
		instaService = accessor.get(IInstantiationService);
	}

	suite('validateRequest - invalid', () => {
		let wrapper: CopilotLanguageModelWrapper;
		let endpoint: IChatEndpoint;
		setup(async () => {
			createAccessor();
			endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
			wrapper = instaService.createInstance(CopilotLanguageModelWrapper);
		});

		const runTest = async (messages: vscode.LanguageModelChatMessage[], tools?: vscode.LanguageModelChatTool[], errMsg?: string) => {
			await assert.rejects(
				() => wrapper.provideLanguageModelResponse(endpoint, messages, { tools, requestInitiator: 'unknown', toolMode: vscode.LanguageModelChatToolMode.Auto }, vscode.extensions.all[0].id, { report: () => { } }, CancellationToken.None),
				err => {
					errMsg ??= 'Invalid request';
					assert.ok(err instanceof Error, 'expected an Error');
					assert.ok(err.message.includes(errMsg), `expected error to include "${errMsg}", got ${err.message}`);
					return true;
				}
			);
		};

		test('empty', async () => {
			await runTest([]);
		});

		test('bad tool name', async () => {
			await runTest([vscode.LanguageModelChatMessage.User('hello')], [{ name: 'hello world', description: 'my tool' }], 'Invalid tool name');
		});
	});

	suite('validateRequest - valid', () => {
		let wrapper: CopilotLanguageModelWrapper;
		let endpoint: IChatEndpoint;
		setup(async () => {
			createAccessor();
			endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
			wrapper = instaService.createInstance(CopilotLanguageModelWrapper);
		});
		const runTest = async (messages: vscode.LanguageModelChatMessage[], tools?: vscode.LanguageModelChatTool[]) => {
			await wrapper.provideLanguageModelResponse(endpoint, messages, { tools, requestInitiator: 'unknown', toolMode: vscode.LanguageModelChatToolMode.Auto }, vscode.extensions.all[0].id, { report: () => { } }, CancellationToken.None);
		};

		test('simple', async () => {
			await runTest([vscode.LanguageModelChatMessage.User('hello')]);
		});

		test('tool call and user message', async () => {
			const toolCall = vscode.LanguageModelChatMessage.Assistant('');
			toolCall.content = [new vscode.LanguageModelToolCallPart('id', 'func', { param: 123 })];
			const toolResult = vscode.LanguageModelChatMessage.User('');
			toolResult.content = [new vscode.LanguageModelToolResultPart('id', [new vscode.LanguageModelTextPart('result')])];
			await runTest([toolCall, toolResult, vscode.LanguageModelChatMessage.User('user message')]);
		});

		test('good tool name', async () => {
			await runTest([vscode.LanguageModelChatMessage.User('hello2')], [{ name: 'hello_world', description: 'my tool' }]);
		});
	});

	suite('usage emission', () => {
		let wrapper: CopilotLanguageModelWrapper;
		let endpoint: IChatEndpoint;
		let fetcher: MockChatMLFetcher;
		setup(async () => {
			createAccessor();
			fetcher = accessor.get(IChatMLFetcher) as MockChatMLFetcher;
			endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
			wrapper = instaService.createInstance(CopilotLanguageModelWrapper);
		});

		test('reports usage as a LanguageModelDataPart', async () => {
			const expectedUsage = {
				prompt_tokens: 100,
				completion_tokens: 50,
				total_tokens: 150,
				prompt_tokens_details: { cached_tokens: 10 }
			};
			fetcher.setNextResponse({
				type: ChatFetchResponseType.Success,
				requestId: 'test-request-id',
				serverRequestId: 'test-server-request-id',
				usage: expectedUsage,
				value: 'hello',
				resolvedModel: 'test-model'
			});

			const reportedParts: vscode.LanguageModelResponsePart2[] = [];
			await wrapper.provideLanguageModelResponse(
				endpoint,
				[vscode.LanguageModelChatMessage.User('hello')],
				{ requestInitiator: 'unknown', toolMode: vscode.LanguageModelChatToolMode.Auto },
				vscode.extensions.all[0].id,
				{ report: part => reportedParts.push(part) },
				CancellationToken.None
			);

			const usagePart = reportedParts.find((p): p is vscode.LanguageModelDataPart =>
				p instanceof vscode.LanguageModelDataPart && p.mimeType === CustomDataPartMimeTypes.Usage);
			assert.ok(usagePart, 'expected a usage data part to be reported');
			const decoded = JSON.parse(new TextDecoder().decode(usagePart.data));
			assert.deepStrictEqual(decoded, expectedUsage);
		});
	});

	suite('reasoning done marker', () => {
		let wrapper: CopilotLanguageModelWrapper;
		let endpoint: IChatEndpoint;
		let fetcher: IChatMLFetcher;
		setup(async () => {
			createAccessor();
			fetcher = accessor.get(IChatMLFetcher);
			endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
			wrapper = instaService.createInstance(CopilotLanguageModelWrapper);
		});

		test('text sharing a delta with the last reasoning chunk is not split by the marker', async () => {
			const deltas: IResponseDelta[] = [
				{ text: '', thinking: { text: 'Plan' } },
				// An OpenAI-compatible endpoint can send the last reasoning chunk and the first text chunk together.
				{ text: 'Verif', thinking: { text: ' the fix.' } },
				{ text: 'ying the fix' },
			];
			fetcher.fetchOne = async options => {
				let text = '';
				for (const delta of deltas) {
					text += delta.text;
					await options.finishedCb?.(text, 0, delta);
				}
				return {
					type: ChatFetchResponseType.Success,
					requestId: 'test-request-id',
					serverRequestId: 'test-server-request-id',
					usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } },
					value: text,
					resolvedModel: 'test-model'
				};
			};

			const reportedParts: vscode.LanguageModelResponsePart2[] = [];
			await wrapper.provideLanguageModelResponse(
				endpoint,
				[vscode.LanguageModelChatMessage.User('hello')],
				{ requestInitiator: 'unknown', toolMode: vscode.LanguageModelChatToolMode.Auto },
				vscode.extensions.all[0].id,
				{ report: part => reportedParts.push(part) },
				CancellationToken.None
			);

			assert.deepStrictEqual(reportedParts
				.filter(part => !(part instanceof vscode.LanguageModelDataPart))
				.map(part => part instanceof vscode.LanguageModelThinkingPart
					? { thinking: part.value, done: part.metadata?.vscode_reasoning_done }
					: (part as vscode.LanguageModelTextPart).value), [
				{ thinking: 'Plan', done: undefined },
				{ thinking: ' the fix.', done: undefined },
				{ thinking: '', done: true },
				'Verif',
				'ying the fix',
			]);
		});
	});

	suite('length finish reason', () => {
		let wrapper: CopilotLanguageModelWrapper;
		let endpoint: IChatEndpoint;
		let fetcher: MockChatMLFetcher;
		setup(async () => {
			createAccessor();
			fetcher = accessor.get(IChatMLFetcher) as MockChatMLFetcher;
			endpoint = await accessor.get(IEndpointProvider).getChatEndpoint('copilot-utility');
			wrapper = instaService.createInstance(CopilotLanguageModelWrapper);
		});

		test('does not throw when the response is truncated due to length', async () => {
			// A model (e.g. a custom/BYOK endpoint) can legitimately stop generating
			// because it hit the context window ceiling, returning finish_reason "length"
			// together with the partial text it already streamed. This must not surface
			// as a hard "Response too long." failure that discards the generated text.
			fetcher.setNextResponse({
				type: ChatFetchResponseType.Length,
				reason: 'Response too long.',
				requestId: 'test-request-id',
				serverRequestId: 'test-server-request-id',
				truncatedValue: 'partial answer'
			});

			await wrapper.provideLanguageModelResponse(
				endpoint,
				[vscode.LanguageModelChatMessage.User('hello')],
				{ requestInitiator: 'unknown', toolMode: vscode.LanguageModelChatToolMode.Auto },
				vscode.extensions.all[0].id,
				{ report: () => { } },
				CancellationToken.None
			);
		});
	});
});

suite('reasoning effort schema', () => {
	test('claude family prefers high when available', () => {
		assert.strictEqual(pickDefaultReasoningEffort(['low', 'medium', 'high'], 'claude-sonnet-4'), 'high');
	});

	test('claude-opus-5.5 and claude-haiku-5.5 prefer medium when available', () => {
		assert.deepStrictEqual(
			['claude-opus-5.5', 'claude-opus-5-5', 'claude-haiku-5.5', 'claude-sonnet-5.5', 'claude-opus-5', 'claude-fable-5.1', 'claude-opus-5.55'].map(family => pickDefaultReasoningEffort(['low', 'medium', 'high'], family)),
			['medium', 'medium', 'medium', 'high', 'high', 'high', 'high']
		);
	});

	test('Kimi K3 and newer prefer high when available', () => {
		assert.deepStrictEqual(
			['kimi-k2.7-code', 'kimi-k3', 'kimi-k3.5', 'kimi-k4'].map(family => pickDefaultReasoningEffort(['low', 'high', 'max'], family)),
			['low', 'high', 'high', 'high']
		);
	});

	test('non-claude family prefers medium when available', () => {
		assert.strictEqual(pickDefaultReasoningEffort(['low', 'medium', 'high'], 'gpt-5'), 'medium');
		assert.strictEqual(pickDefaultReasoningEffort(['low', 'medium', 'high'], 'some-other-family'), 'medium');
	});

	test('falls back to first advertised level when preferred is missing', () => {
		// Claude without 'high' → first
		assert.strictEqual(pickDefaultReasoningEffort(['low', 'medium'], 'claude-haiku'), 'low');
		// Other family without 'medium' → first
		assert.strictEqual(pickDefaultReasoningEffort(['low', 'high'], 'unknown-family'), 'low');
	});

	test('returns undefined for empty levels', () => {
		assert.strictEqual(pickDefaultReasoningEffort([], 'gpt-5'), undefined);
	});

	test('buildReasoningEffortSchemaProperty always sets a concrete default for non-empty levels', () => {
		const prop = buildReasoningEffortSchemaProperty(['low', 'high'], 'unknown-family');
		assert.strictEqual(prop.default, 'low', 'expected first advertised level, never undefined');
		assert.deepStrictEqual(prop.enum, ['low', 'high']);
		assert.strictEqual(prop.group, 'navigation');
	});
});

suite('normalizeTokenPrices', () => {
	test('returns undefined for undefined input', () => {
		assert.strictEqual(normalizeTokenPrices(undefined), undefined);
	});

	test('returns undefined when default tier is missing or incomplete', () => {
		assert.strictEqual(normalizeTokenPrices({ batch_size: 1_000_000 }), undefined);
		assert.strictEqual(normalizeTokenPrices({ default: { input_price: 100 } }), undefined);
	});

	test('converts tiered AIU prices to credits per 1M tokens', () => {
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 3, output_price: 15, cache_price: 0.375, cache_write_price: 1.5 },
		});
		assert.ok(result);
		assert.strictEqual(result.default.inputPrice, 3);
		assert.strictEqual(result.default.outputPrice, 15);
		assert.strictEqual(result.default.cachePrice, 0.375);
		assert.strictEqual(result.default.cacheWritePrice, 1.5);
		assert.strictEqual(result.longContext, undefined);
	});

	test('leaves cacheWritePrice undefined when absent from response', () => {
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 3, output_price: 15 },
		});
		assert.ok(result);
		assert.strictEqual(result.default.cachePrice, undefined);
		assert.strictEqual(result.default.cacheWritePrice, undefined);
	});

	test('includes long-context tier when present', () => {
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 3, output_price: 15, cache_price: 0.375, cache_write_price: 1.5 },
			long_context: { input_price: 6, output_price: 30, cache_price: 0.75, cache_write_price: 3 },
		});
		assert.ok(result);
		assert.strictEqual(result.default.inputPrice, 3);
		assert.strictEqual(result.default.cacheWritePrice, 1.5);
		assert.strictEqual(result.longContext?.inputPrice, 6);
		assert.strictEqual(result.longContext?.outputPrice, 30);
		assert.strictEqual(result.longContext?.cachePrice, 0.75);
		assert.strictEqual(result.longContext?.cacheWritePrice, 3);
	});

	test('includes long-context tier when cache_write_price differs from default', () => {
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 3, output_price: 15, cache_write_price: 1.5 },
			long_context: { input_price: 3, output_price: 15, cache_write_price: 3 },
		});
		assert.ok(result);
		assert.ok(result.longContext, 'long-context tier should be included when cache_write_price differs');
		assert.strictEqual(result.longContext?.cacheWritePrice, 3);
	});

	test('converts legacy flat nano-AIU prices to credits per 1M tokens', () => {
		// Shape returned by the cloud agents endpoint (/agents/swe/models)
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			input_price: 500_000_000_000,
			output_price: 2_500_000_000_000,
			cache_price: 50_000_000_000,
		});
		assert.ok(result);
		assert.strictEqual(result.default.inputPrice, 500);
		assert.strictEqual(result.default.outputPrice, 2500);
		assert.strictEqual(result.default.cachePrice, 50);
		assert.strictEqual(result.default.cacheWritePrice, undefined);
		assert.strictEqual(result.longContext, undefined);
	});

	test('reads the current CAPI field names max_prompt_tokens and cache_read_price (regression for #330481)', () => {
		// CAPI renamed `context_max` to `max_prompt_tokens` and `cache_price` to
		// `cache_read_price`. Missing `contextMax` makes the model picker drop the
		// Context Size control entirely and lets requests run on the full window.
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 1000, output_price: 5000, cache_read_price: 100, cache_write_price: 1250, max_prompt_tokens: 200_000 },
			long_context: { input_price: 2000, output_price: 5000, cache_read_price: 200, cache_write_price: 1250, max_prompt_tokens: 936_000 },
		});
		assert.deepStrictEqual(result, {
			default: { inputPrice: 1000, outputPrice: 5000, cachePrice: 100, cacheWritePrice: 1250, contextMax: 200_000 },
			longContext: { inputPrice: 2000, outputPrice: 5000, cachePrice: 200, cacheWritePrice: 1250, contextMax: 936_000 },
		});
	});

	test('a free long-context tier is dropped but still reports the default contextMax', () => {
		// Identical prices across tiers means no surcharge, yet the default tier's
		// context max must survive so the picker can offer the smaller window.
		const result = normalizeTokenPrices({
			batch_size: 1_000_000,
			default: { input_price: 1000, output_price: 5000, cache_read_price: 100, max_prompt_tokens: 200_000 },
			long_context: { input_price: 1000, output_price: 5000, cache_read_price: 100, max_prompt_tokens: 936_000 },
		});
		assert.ok(result);
		assert.strictEqual(result.default.contextMax, 200_000);
		assert.strictEqual(result.longContext, undefined);
	});
});
