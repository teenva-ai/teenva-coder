/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Throttler } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ILogService } from '../../log/common/log.js';
import type { IByokLmChatResult, IByokLmModelInfo } from '../common/agentHostByokLm.js';
import { clientByokLmCancelParamsValidator, clientByokLmChatParamsValidator, ClientByokLmDeltaNotification, ClientByokLmModelsNotification, toClientByokLmModel, type ClientByokLmDeltaParams, type IAgentHostClientByokLmProvider } from '../common/clientByokLmProtocol.js';

interface IRunningRequest {
	readonly hostRequestId: string;
	readonly cancellation: CancellationTokenSource;
}

export interface IAgentHostClientByokLmSender {
	(method: typeof ClientByokLmModelsNotification, params: { models: IByokLmModelInfo[] }): void;
	(method: typeof ClientByokLmDeltaNotification, params: ClientByokLmDeltaParams): void;
}

/**
 * Serves the window's models to one agent host over one connection. It lives as long as the connection: a new one sends
 * the model list again, and the requests of a lost one are ended, because nobody can receive their answer.
 */
export class AgentHostClientByokLmServer extends Disposable {

	/** By the id used in this window. The host's own ids could be the same as those of another host. */
	private readonly _requests = new Map<string, IRunningRequest>();
	private readonly _throttler = this._register(new Throttler());
	private _sentModels: IByokLmModelInfo[] | undefined;

	constructor(
		private readonly _provider: IAgentHostClientByokLmProvider,
		private readonly _send: IAgentHostClientByokLmSender,
		private readonly _logService: ILogService,
	) {
		super();
		this._register(this._provider.onDidChangeModels(() => this._sendModels()));
		this._register(this._provider.onDidDelta(({ requestId, ...delta }) => {
			const request = this._requests.get(requestId);
			if (request && !request.cancellation.token.isCancellationRequested) {
				this._send(ClientByokLmDeltaNotification, { ...delta, requestId: request.hostRequestId });
			}
		}));
		this._register(toDisposable(() => {
			for (const { cancellation } of this._requests.values()) {
				cancellation.cancel();
			}
		}));
		this._sendModels();
	}

	async chat(params: unknown): Promise<IByokLmChatResult> {
		const { requestId: hostRequestId, request } = clientByokLmChatParamsValidator.validateOrThrow(params);
		if (this._find(hostRequestId)) {
			throw new Error(`The model request ${hostRequestId} is already running`);
		}
		const requestId = generateUuid();
		const cancellation = new CancellationTokenSource();
		this._requests.set(requestId, { hostRequestId, cancellation });
		try {
			return await this._provider.chat({ ...request, modelOptions: request.modelOptions && { ...request.modelOptions }, requestId }, cancellation.token);
		} finally {
			this._requests.delete(requestId);
			cancellation.dispose();
		}
	}

	cancel(params: unknown): void {
		const { content } = clientByokLmCancelParamsValidator.validate(params);
		if (content) {
			this._find(content.requestId)?.cancellation.cancel();
		}
	}

	private _find(hostRequestId: string): IRunningRequest | undefined {
		return [...this._requests.values()].find(request => request.hostRequestId === hostRequestId);
	}

	/** The throttler keeps the order, so a slow older list never replaces a newer one. */
	private _sendModels(): void {
		this._throttler.queue(async () => {
			try {
				const models = (await this._provider.listModels(CancellationToken.None)).map(toClientByokLmModel);
				if (!this._store.isDisposed && !equals(models, this._sentModels)) {
					this._sentModels = models;
					this._send(ClientByokLmModelsNotification, { models });
				}
			} catch (error) {
				this._logService.warn('[AgentHostClientByokLm] Failed to list the models for the agent host', error);
			}
		});
	}
}
