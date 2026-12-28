/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { commands, languages } from 'vscode';
import { ITeenvaSuggestionModelService } from '../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { Disposable } from '../../../util/vs/base/common/lifecycle';
import { autorun, observableFromEvent } from '../../../util/vs/base/common/observableInternal';
import { registerUnificationCommands } from '../../completions-core/vscode-node/completionsServiceBridges';
import { ICopilotInlineCompletionItemProviderService } from '../common/copilotInlineCompletionItemProviderService';

/** Offers grey text while a teenva-ai model with a key is set. */
export class CompletionsCoreContribution extends Disposable {

	constructor(
		@ICopilotInlineCompletionItemProviderService providerService: ICopilotInlineCompletionItemProviderService,
		@ITeenvaSuggestionModelService suggestionModelService: ITeenvaSuggestionModelService,
	) {
		super();

		const hasModel = observableFromEvent(this, suggestionModelService.onDidChangeModel, () => suggestionModelService.model !== undefined);

		this._register(autorun(reader => {
			const active = hasModel.read(reader);
			if (active) {
				reader.store.add(languages.registerInlineCompletionItemProvider(
					{ pattern: '**' },
					providerService.getOrCreateProvider(),
					{ debounceDelayMs: 0, excludes: ['teenva.agent'], groupId: 'completions' }, // the engine has its own debounce
				));
				reader.store.add(providerService.getOrCreateInstantiationService().invokeFunction(registerUnificationCommands));
			}
			void commands.executeCommand('setContext', 'teenva.agent.extensionUnification.activated', active);
			void commands.executeCommand('setContext', 'teenva.agent.activated', active);
		}));
	}
}
