/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { NullIgnoreService } from '../../../../../../platform/ignore/common/ignoreService';
import { ITeenvaSuggestionModelService } from '../../../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { Event } from '../../../../../../util/vs/base/common/event';
import { URI } from '../../../../../../util/vs/base/common/uri';
import { ICompletionsCopilotTokenManager } from '../../../lib/src/auth/copilotTokenManager';
import { ICompletionsUserErrorNotifierService } from '../../../lib/src/error/userErrorNotifier';
import { ExpConfig } from '../../../lib/src/experiments/expConfig';
import { Features } from '../../../lib/src/experiments/features';
import { CompletionsFiltersInfo } from '../../../lib/src/experiments/featuresService';
import { FilterSettings } from '../../../lib/src/experiments/filters';
import { ICompletionsSpeculativeRequestCache } from '../../../lib/src/ghostText/speculativeRequestCache';
import { ICompletionsModelManagerService } from '../../../lib/src/openai/model';
import { TelemetryData, TelemetryWithExp } from '../../../lib/src/telemetry';
import { ICompletionsTelemetryUserConfigService } from '../../../lib/src/telemetry/userConfig';
import { TokenizerName } from '../../../prompt/src/tokenization';
import { mayRead } from './suggestionFile';

const MODEL_ID = 'teenva-ai';
const MAY_READ_CACHE_MS = 30_000;

/** The limits for teenva-ai. The model is shared with the agent, so they are modest. No experiments. */
export class TeenvaFeatures extends Features {

	override async updateExPValuesAndAssignments(_filters?: CompletionsFiltersInfo, data = TelemetryData.createAndMarkAsIssued()): Promise<TelemetryWithExp> {
		return new TelemetryWithExp(data.properties, data.measurements, data.issuedTime, await this.getFallbackExpAndFilters());
	}

	override async getFallbackExpAndFilters() {
		return { filters: new FilterSettings({}), exp: ExpConfig.createEmptyConfig() };
	}

	override completionsDebounce() { return 100; }
	override completionsDelay() { return 0; }
	/** 500 of these are kept free for the answer, 15% of the rest is for the text after the cursor. */
	override maxPromptCompletionTokens() { return 2700; }
	override suffixPercent() { return 15; }
	override maxSimilarSnippets() { return 2; }
}

export class TeenvaModelManager implements ICompletionsModelManagerService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChangeModels = Event.None;

	getGenericCompletionModels() {
		return [{ modelId: MODEL_ID, label: MODEL_ID, preview: false, tokenizer: TokenizerName.o200k }];
	}
	getDefaultModelId() { return MODEL_ID; }
	getTokenizerForModel() { return TokenizerName.o200k; }
	getCurrentModelRequestInfo() {
		return { modelId: MODEL_ID, modelChoiceSource: 'default' as const, headers: {} };
	}
}

/** Keeps files that a project hook protects out of the prompt. */
export class TeenvaIgnoreService extends NullIgnoreService {
	private readonly answers = new Map<string, { until: number; mayRead: Promise<boolean> }>();

	constructor(@ITeenvaSuggestionModelService private readonly modelService: ITeenvaSuggestionModelService) {
		super();
	}

	override async isCopilotIgnored(file: URI): Promise<boolean> {
		const key = file.toString();
		let answer = this.answers.get(key);
		if (!answer || answer.until < Date.now()) {
			if (this.answers.size > 500) {
				this.answers.clear();
			}
			answer = { until: Date.now() + MAY_READ_CACHE_MS, mayRead: mayRead(this.modelService, key) };
			this.answers.set(key, answer);
		}
		return !await answer.mayRead;
	}
}

/** There is no sign-in: the key of the model is used instead. */
export class NoTokenManager implements ICompletionsCopilotTokenManager {
	declare readonly _serviceBrand: undefined;
	readonly token = undefined;
	async primeToken() { return false; }
	async getToken(): Promise<never> { throw new Error('No sign-in is used for inline suggestions'); }
	resetToken() { }
	getLastToken() { return undefined; }
}

export class NoTelemetryUserConfig implements ICompletionsTelemetryUserConfigService {
	declare readonly _serviceBrand: undefined;
	getProperties() { return {}; }
	readonly trackingId = undefined;
	readonly optedIn = false;
	readonly ftFlag = '';
}

export class NoSpeculativeRequests implements ICompletionsSpeculativeRequestCache {
	declare readonly _serviceBrand: undefined;
	set() { }
	async request() { }
}

export class NoErrorPopups implements ICompletionsUserErrorNotifierService {
	declare readonly _serviceBrand: undefined;
	notifyUser() { }
}
