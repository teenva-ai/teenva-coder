/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../../../base/common/observable.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getByokLmSelectionModelId, IAgentHostByokLmHandler, IByokLmChatRequest, IByokLmChatResult, IByokLmModelInfo } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { IAgentHostClientByokLmProvider, IAgentHostClientByokLmService, servesAgentHostClientByokLm } from '../../../../../../platform/agentHost/common/clientByokLmProtocol.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IAgentHostModelSourceStatusService } from './agentHostModelSourceStatusService.js';
import { IAgentHostModelAccessService } from './agentHostModelAccess.js';

/** What a remote host may set. Other options can have a meaning inside this window. */
const ALLOWED_MODEL_OPTIONS = ['temperature', 'top_p', 'max_tokens'];

/**
 * Offers the window's own models to agent hosts on other machines: the same models and the same handler as for the local
 * host, but only after the user allowed it for that host.
 */
export class AgentHostClientByokLmService implements IAgentHostClientByokLmService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IAgentHostByokLmHandler private readonly _handler: IAgentHostByokLmHandler,
		@IAgentHostModelAccessService private readonly _accessService: IAgentHostModelAccessService,
	) { }

	createProvider(address: string): IAgentHostClientByokLmProvider {
		const handler = this._handler;
		return {
			get onDidChangeModels() { return handler.onDidChangeModels ?? Event.None; },
			get onDidDelta() { return handler.onDidDelta; },
			isEnabled: () => true,
			listModels: token => this._listModels(token),
			chat: (request, token) => this._chat(address, request, token),
		};
	}

	private _listModels(token: CancellationToken): Promise<IByokLmModelInfo[]> {
		return this._handler.listModels(token, true);
	}

	private async _chat(address: string, request: IByokLmChatRequest, token: CancellationToken): Promise<IByokLmChatResult> {
		// The handler also runs models that the user hid, so check against the list the host got.
		const models = (await this._listModels(token)).filter(model => model.vendor === request.vendor);
		const model = models.find(model => getByokLmSelectionModelId(model) === request.modelId) ?? models.find(model => model.id === request.modelId);
		if (!model) {
			return { output: [], error: `The model ${request.vendor}/${request.modelId} is not available in the editor window` };
		}
		if (!await this._accessService.requestAccess(address, token)) {
			return { output: [], error: 'The model is not allowed for this server' };
		}
		const modelOptions = request.modelOptions && Object.fromEntries(Object.entries(request.modelOptions).filter(([key]) => ALLOWED_MODEL_OPTIONS.includes(key)));
		return this._handler.chat({ ...request, modelId: getByokLmSelectionModelId(model), modelOptions }, token);
	}
}

/** Reports which hosts use the window's models, so the model picker and the notifications know it. */
export class AgentHostClientByokLmStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostClientByokLmStatus';

	constructor(
		@IAgentHostConnectionsService connectionsService: IAgentHostConnectionsService,
		@IAgentHostModelSourceStatusService statusService: IAgentHostModelSourceStatusService,
	) {
		super();
		const connections = observableFromEvent(this, connectionsService.onDidChangeConnections, () => connectionsService.connections);
		this._register(autorun(reader => {
			const authorities = new Set<string>();
			for (const { authority, connection } of connections.read(reader)) {
				const result = connection?.initializeResult.read(reader);
				if (connection && (!result || servesAgentHostClientByokLm(result))) {
					authorities.add(authority);
				}
			}
			statusService.setBridgedAuthorities(authorities);
		}));
	}
}
