/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';

export const IAgentHostModelSourceStatusService = createDecorator<IAgentHostModelSourceStatusService>('agentHostModelSourceStatusService');

/**
 * Which agent hosts serve this window's BYOK models, directly from its model
 * sources or through the window, so the window's BYOK bridge stops listing the
 * former, and a remote session doesn't warn that they're missing.
 */
export interface IAgentHostModelSourceStatusService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** The language model identifiers of the models the local agent host serves directly. */
	readonly locallyServedModels: ReadonlySet<string>;
	/** Whether the agent host with the connection authority serves this window's models, or is setting them up. */
	isServing(authority: string): boolean;
	/**
	 * Whether the agent host with the connection authority would serve this window's models, including models the
	 * user adds later: it asks the window to run them, or this window registers its model sources with the host, and
	 * an agent of the host reads them.
	 */
	canServe(authority: string): boolean;
	setServedModels(locallyServedModels: ReadonlySet<string>, servingAuthorities: ReadonlySet<string>, servableAuthorities: ReadonlySet<string>): void;
	/** The connected agent hosts that ask this window to run its models, and those that did not tell yet. */
	setBridgedAuthorities(authorities: ReadonlySet<string>): void;
}

export class AgentHostModelSourceStatusService extends Disposable implements IAgentHostModelSourceStatusService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private _locallyServedModels: ReadonlySet<string> = new Set();
	private _servingAuthorities: ReadonlySet<string> = new Set();
	private _servableAuthorities: ReadonlySet<string> = new Set();
	private _bridgedAuthorities: ReadonlySet<string> = new Set();

	get locallyServedModels(): ReadonlySet<string> {
		return this._locallyServedModels;
	}

	isServing(authority: string): boolean {
		return this._servingAuthorities.has(authority) || this._bridgedAuthorities.has(authority);
	}

	canServe(authority: string): boolean {
		return this._servableAuthorities.has(authority) || this._bridgedAuthorities.has(authority);
	}

	setServedModels(locallyServedModels: ReadonlySet<string>, servingAuthorities: ReadonlySet<string>, servableAuthorities: ReadonlySet<string>): void {
		if (!setEquals(locallyServedModels, this._locallyServedModels) || !setEquals(servingAuthorities, this._servingAuthorities) || !setEquals(servableAuthorities, this._servableAuthorities)) {
			this._locallyServedModels = locallyServedModels;
			this._servingAuthorities = servingAuthorities;
			this._servableAuthorities = servableAuthorities;
			this._onDidChange.fire();
		}
	}

	setBridgedAuthorities(authorities: ReadonlySet<string>): void {
		if (!setEquals(authorities, this._bridgedAuthorities)) {
			this._bridgedAuthorities = authorities;
			this._onDidChange.fire();
		}
	}
}

function setEquals(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	return a.size === b.size && [...a].every(value => b.has(value));
}

// Registered here rather than with the registrar, so surfaces that offer to add models can read it wherever they run.
registerSingleton(IAgentHostModelSourceStatusService, AgentHostModelSourceStatusService, InstantiationType.Delayed);
