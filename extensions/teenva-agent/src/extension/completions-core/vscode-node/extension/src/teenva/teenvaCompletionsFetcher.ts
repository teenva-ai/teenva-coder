/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { l10n } from 'vscode';
import { ILogService } from '../../../../../../platform/log/common/logService';
import { Completions, ICompletionsFetchService } from '../../../../../../platform/nesFetch/common/completionsFetchService';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService } from '../../../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { CancellationToken } from '../../../../../../util/vs/base/common/cancellation';
import { Disposable } from '../../../../../../util/vs/base/common/lifecycle';
import { CancellationToken as ICancellationToken } from '../../../types/src';
import { CompletionError, CompletionParams, CompletionRequest, CompletionResults, FinishedCallback, ICompletionsOpenAIFetcherService, LiveOpenAIFetcher, postProcessChoices } from '../../../lib/src/openai/fetch';
import { APIChoice, getStops, getTopP } from '../../../lib/src/openai/openai';
import { ICompletionsStatusReporter } from '../../../lib/src/progress';
import { TelemetryWithExp } from '../../../lib/src/telemetry';
import { mayRead } from './suggestionFile';

const MAX_TOKENS = 256;
const FIRST_PAUSE_MS = 2_000;
const MAX_PAUSE_MS = 60_000;

/** Sends completion requests to the teenva-ai server with the user's own key. */
export class TeenvaCompletionsFetcher extends Disposable implements ICompletionsOpenAIFetcherService {
	declare readonly _serviceBrand: undefined;

	/** Why no requests are sent until the model or the key changes. */
	private stopReason: string | undefined;
	private failures = 0;
	private pausedUntil = 0;

	constructor(
		@ITeenvaSuggestionModelService private readonly modelService: ITeenvaSuggestionModelService,
		@ICompletionsFetchService private readonly fetchService: ICompletionsFetchService,
		@ICompletionsStatusReporter private readonly statusReporter: ICompletionsStatusReporter,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(modelService.onDidChangeModel(() => {
			this.stopReason = undefined;
			this.failures = 0;
			this.pausedUntil = 0;
			statusReporter.forceNormal();
		}));
	}

	async fetchAndStreamCompletions(
		params: CompletionParams,
		baseTelemetryData: TelemetryWithExp,
		finishedCb: FinishedCallback,
		cancel: ICancellationToken = CancellationToken.None,
	): Promise<CompletionResults | CompletionError> {
		if (this.stopReason) {
			return { type: 'canceled', reason: this.stopReason };
		}
		if (Date.now() < this.pausedUntil) {
			this.showPause();
			return { type: 'canceled', reason: 'paused after a failed request' };
		}
		if (!params.uri || !await mayRead(this.modelService, params.uri)) {
			return { type: 'canceled', reason: 'this file may not be sent to the model' };
		}
		const model = this.modelService.model;
		if (!model || cancel.isCancellationRequested) {
			return { type: 'canceled', reason: 'before fetch request' };
		}

		const context = params.prompt.context;
		const request: CompletionRequest = {
			prompt: params.prompt.prefix,
			suffix: params.prompt.suffix,
			temperature: 0,
			top_p: getTopP(),
			stop: params.postOptions?.stop ?? getStops(params.languageId),
			max_tokens: Math.min(params.postOptions?.max_tokens ?? MAX_TOKENS, MAX_TOKENS),
			n: 1,
			stream: true,
			extra: context?.length ? { ...params.extra, context } : params.extra,
		};
		const url = `${model.completionsBaseUrl}/v1/engines/${encodeURIComponent(model.modelId)}/completions`;
		const response = await this.fetchService.fetch(url, model.apiKey, request, params.ourRequestId, cancel, { 'User-Agent': 'TeenvaCoder' });

		if (response.isError()) {
			const error = response.err;
			if (error instanceof Completions.RequestCancelled || cancel.isCancellationRequested) {
				return { type: 'canceled', reason: 'during fetch request' };
			}
			if (error instanceof Completions.UnsuccessfulResponse) {
				this.handleStatus(model, error.status, Number(error.headers.get('retry-after')));
				return { type: 'failed', reason: `status ${error.status}` };
			}
			this.pause(model, error.error.message);
			return { type: 'failed', reason: 'network error' };
		}

		const choices = LiveOpenAIFetcher.convertStreamToApiChoices(response.val, finishedCb, baseTelemetryData, cancel, true);
		return {
			type: 'success',
			choices: postProcessChoices(this.watch(model, choices, cancel)),
			getProcessingTime: () => 0,
		};
	}

	/** Passes the choices on and pauses when the answer breaks off. */
	private async *watch(model: ITeenvaSuggestionModel, choices: AsyncIterable<APIChoice>, cancel: ICancellationToken): AsyncIterable<APIChoice> {
		try {
			yield* choices;
			this.failures = 0;
		} catch (error) {
			if (!cancel.isCancellationRequested) {
				this.pause(model, String(error));
			}
		}
	}

	private handleStatus(model: ITeenvaSuggestionModel, status: number, retryAfterSeconds: number): void {
		if (status === 401 || status === 403) {
			this.stop(model, l10n.t('The server did not accept the API key. Inline suggestions are off until the key changes.'));
		} else if (status === 404) {
			this.stop(model, l10n.t('This server has no inline suggestions. They are off until the model changes.'));
		} else {
			this.pause(model, `status ${status}`, retryAfterSeconds * 1000);
		}
	}

	private stop(model: ITeenvaSuggestionModel, reason: string): void {
		if (model !== this.modelService.model) {
			return; // the answer belongs to an older key
		}
		this.stopReason = reason;
		this.logService.warn(`[completions] ${reason}`);
		this.statusReporter.setError(reason);
	}

	private pause(model: ITeenvaSuggestionModel, cause: string, atLeastMs = 0): void {
		if (model !== this.modelService.model) {
			return;
		}
		const pauseMs = Math.min(Math.max(FIRST_PAUSE_MS * 2 ** this.failures++, atLeastMs || 0), MAX_PAUSE_MS);
		this.pausedUntil = Date.now() + pauseMs;
		this.logService.info(`[completions] request failed (${cause}), next one in ${pauseMs} ms at the earliest`);
		this.showPause();
	}

	private showPause(): void {
		this.statusReporter.setWarning(l10n.t('The server is not answering right now. Inline suggestions will try again shortly.'));
	}
}
