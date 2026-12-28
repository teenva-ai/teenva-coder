/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IActiveClient } from '../../common/agent.js';
import type { AgentSelection } from '../../common/state/protocol/state.js';
import type { Customization, ToolResultContent, Turn } from '../../common/state/sessionState.js';
import type { ITeenvaCommandOutput, ITeenvaCustomAgent, ITeenvaGlobRule, ITeenvaSkill } from './teenvaRuntime.js';

/** Shows the output of the commands of one chat while they run. */
export interface ITeenvaTerminals extends IDisposable {
	/**
	 * Takes the next piece of a command. Returns the block that belongs to the tool call when it is new or has changed:
	 * at the first piece, and at the end with the exit code. A background command goes on after its tool call has ended.
	 */
	handle(event: ITeenvaCommandOutput): ToolResultContent | undefined;
	/** Makes the output of saved turns readable again after a restart. */
	restore(turns: readonly Turn[]): void;
}

export interface ITeenvaCustomizationRequest {
	readonly chat: URI;
	/** The connected windows. Each brings the user's skills, agents, rules and plugins. */
	readonly clients: readonly IActiveClient[];
	readonly agent: AgentSelection | undefined;
	readonly prompt: string;
}

/** What the agent loop gets for one message. */
export interface ITeenvaChatCustomizations {
	readonly skills: readonly ITeenvaSkill[];
	/** Names of the skills the user called with `/name`. */
	readonly invokedSkills: readonly string[];
	readonly rules: readonly string[];
	readonly globRules: readonly ITeenvaGlobRule[];
	readonly customAgent: ITeenvaCustomAgent | undefined;
	/** Shown to the user, for example when the chosen agent no longer exists. */
	readonly problems: readonly string[];
}

/** Loads the user's skills, custom agents, rules and plugins. */
export interface ITeenvaCustomizations extends IDisposable {
	readonly onDidChange: Event<void>;
	/** Never throws: what cannot be read is left out and named in `problems`. */
	resolve(request: ITeenvaCustomizationRequest): Promise<ITeenvaChatCustomizations>;
	/** What the window shows for a chat, with the state of each entry. */
	list(chat: URI, clients: readonly IActiveClient[]): Promise<readonly Customization[]>;
}
