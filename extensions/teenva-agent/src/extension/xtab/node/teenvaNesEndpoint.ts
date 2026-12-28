/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatFetchResponseType, ChatResponse } from '../../../platform/chat/common/commonTypes';
import { getTextPart, roleToString } from '../../../platform/chat/common/globalStringUtils';
import { NO_FETCH_TELEMETRY, IFetcherService } from '../../../platform/networking/common/fetcherService';
import { IChatEndpoint, IMakeChatRequestOptions } from '../../../platform/networking/common/networking';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService } from '../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { CancellationToken } from '../../../util/vs/base/common/cancellation';
import { SSEParser } from '../../../util/vs/base/common/sseParser';
import { URI } from '../../../util/vs/base/common/uri';
import { generateUuid } from '../../../util/vs/base/common/uuid';

/** What the next edit provider needs from a model. */
export interface INesEndpoint extends Pick<IChatEndpoint, 'model' | 'urlOrRequestMetadata' | 'makeChatRequest2'> {
	/** Whether the file may be sent to the model. */
	mayRead(file: URI): Promise<boolean>;
}

/** An answer that takes longer is no longer useful. */
export const REQUEST_TIMEOUT_MS = 8000;
/** The model thinks first and the thinking counts too. */
const MAX_TOKENS = 2000;
const FIRST_BACK_OFF_MS = 5000;
const MAX_BACK_OFF_MS = 60_000;

/** Sends next edit requests to `teenva-ai`. Keep one instance: it remembers errors. */
export class TeenvaNesEndpoint implements INesEndpoint {

	/** Set after an error: no request with this model and key before `until`. */
	private _pause: { readonly model: string; readonly until: number } | undefined;
	private _backOffMs = FIRST_BACK_OFF_MS;

	constructor(
		@ITeenvaSuggestionModelService private readonly _modelService: ITeenvaSuggestionModelService,
		@IFetcherService private readonly _fetcherService: IFetcherService,
	) { }

	get model(): string {
		return this._modelService.model?.modelId ?? '';
	}

	get urlOrRequestMetadata(): string {
		return this._modelService.model?.chatUrl ?? '';
	}

	/** False without a model, after a refused key or address, and for a short time after other errors. */
	get isAvailable(): boolean {
		const model = this._modelService.model;
		return !!model && !(this._pause?.model === JSON.stringify(model) && Date.now() < this._pause.until);
	}

	mayRead(file: URI): Promise<boolean> {
		return this._modelService.mayRead(file);
	}

	async makeChatRequest2(options: IMakeChatRequestOptions, token: CancellationToken): Promise<ChatResponse> {
		const ids = { requestId: generateUuid(), serverRequestId: undefined };
		const model = this._modelService.model;
		if (!model || !this.isAvailable) {
			return { type: ChatFetchResponseType.Failed, reason: 'teenva-ai is not available', ...ids };
		}

		const abort = this._fetcherService.makeAbortController();
		const cancelListener = token.onCancellationRequested(() => abort.abort());
		const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
		try {
			if (token.isCancellationRequested) {
				return { type: ChatFetchResponseType.Canceled, reason: 'cancelled', ...ids };
			}
			const response = await this._fetcherService.fetch(model.chatUrl, {
				callSite: NO_FETCH_TELEMETRY,
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${model.apiKey}`,
					'Accept': 'text/event-stream',
					'User-Agent': 'TeenvaCoder',
				},
				json: {
					model: model.modelId,
					messages: options.messages.map(message => ({ role: roleToString(message.role), content: getTextPart(message.content) })),
					stream: true,
					temperature: 0,
					max_tokens: MAX_TOKENS,
					metadata: { client: 'teenva-coder', reasoning: 'low', task: 'next_edit' },
				},
				signal: abort.signal,
				suppressIntegrationId: true,
			});
			if (!response.ok) {
				this._didFail(model, [401, 403, 404].includes(response.status));
				return { type: ChatFetchResponseType.Failed, reason: `HTTP ${response.status}`, ...ids };
			}

			const { text, finishReason } = await readAnswer(response.body, options.finishedCb);
			if (token.isCancellationRequested) {
				return { type: ChatFetchResponseType.Canceled, reason: 'cancelled', ...ids };
			}
			if (finishReason === 'length') {
				return { type: ChatFetchResponseType.Length, reason: 'the answer was cut off', truncatedValue: text, ...ids };
			}
			if (finishReason === undefined) {
				throw new Error('the answer ended early');
			}
			this._pause = undefined;
			this._backOffMs = FIRST_BACK_OFF_MS;
			return { type: ChatFetchResponseType.Success, value: text, usage: undefined, resolvedModel: model.modelId, ...ids };
		} catch (err) {
			if (token.isCancellationRequested) {
				return { type: ChatFetchResponseType.Canceled, reason: 'cancelled', ...ids };
			}
			this._didFail(model, false);
			const reason = abort.signal.aborted ? `no answer within ${REQUEST_TIMEOUT_MS} ms` : String(err);
			return { type: ChatFetchResponseType.Failed, reason, ...ids };
		} finally {
			clearTimeout(timer);
			cancelListener.dispose();
			abort.abort(); // closes the connection when the answer was not read to its end
		}
	}

	private _didFail(model: ITeenvaSuggestionModel, isRefused: boolean): void {
		this._pause = { model: JSON.stringify(model), until: isRefused ? Infinity : Date.now() + this._backOffMs };
		if (!isRefused) {
			this._backOffMs = Math.min(this._backOffMs * 2, MAX_BACK_OFF_MS);
		}
	}
}

/** Reads the event stream. Only `delta.content` counts, the thinking (`delta.reasoning_content`) is skipped. */
async function readAnswer(body: AsyncIterable<Uint8Array>, onText: IMakeChatRequestOptions['finishedCb']): Promise<{ text: string; finishReason: string | undefined }> {
	let text = '';
	let finishReason: string | undefined;
	let parts: string[] = [];
	const parser = new SSEParser(event => {
		if (event.data === '[DONE]') {
			return;
		}
		const data = JSON.parse(event.data);
		if (data.error) {
			throw new Error(data.error.message ?? 'error in the answer');
		}
		const choice = data.choices?.[0];
		if (choice?.delta?.content) {
			parts.push(choice.delta.content);
		}
		finishReason = choice?.finish_reason ?? finishReason;
	});
	for await (const chunk of body) {
		parser.feed(chunk);
		for (const part of parts) {
			text += part;
			await onText?.(text, 0, { text: part });
		}
		parts = [];
	}
	return { text, finishReason };
}
