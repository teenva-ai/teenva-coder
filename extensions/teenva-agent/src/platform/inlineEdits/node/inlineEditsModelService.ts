/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { TaskQueue } from '../../../util/common/async';
import { Emitter, Event } from '../../../util/vs/base/common/event';
import { Disposable } from '../../../util/vs/base/common/lifecycle';
import { constObservable } from '../../../util/vs/base/common/observable';
import { IVSCodeExtensionContext } from '../../extContext/common/extensionContext';
import { LintOptionShowCode, LintOptionWarning, ModelConfiguration, PromptingStrategy } from '../common/dataTypes/xtabPromptOptions';
import { IInlineEditsModelService, IUndesiredModelsManager } from '../common/inlineEditsModelService';

/** How next edit suggestions use `teenva-ai`. The model id and address come from `ITeenvaSuggestionModelService`. */
export const TEENVA_NES_CONFIGURATION: ModelConfiguration = {
	modelName: 'teenva-ai',
	promptingStrategy: PromptingStrategy.TeenvaNextEdit,
	includeTagsInCurrentFile: false,
	currentFile: { maxTokens: 3000 },
	lintOptions: { warnings: LintOptionWarning.NO, showCode: LintOptionShowCode.YES, maxLints: 5, maxLineDistance: 15 },
	nLinesAbove: 5,
	nLinesBelow: 15,
	debounce: 400,
	extraDebounceEndOfLine: 0,
	supportsNextCursorLinePrediction: false,
	supportsUnifiedCompletions: false,
};

/** There is one model, so there is nothing to choose or to load. */
export class InlineEditsModelService implements IInlineEditsModelService {

	declare _serviceBrand: undefined;

	readonly modelInfo = undefined;
	readonly onModelListUpdated = Event.None;
	readonly supportsUnifiedCompletions = constObservable(false);

	async setCurrentModelId(): Promise<void> { }

	selectedModelConfiguration(): ModelConfiguration {
		return TEENVA_NES_CONFIGURATION;
	}

	defaultModelConfiguration(): ModelConfiguration {
		return TEENVA_NES_CONFIGURATION;
	}

	async ensureModelSelection(): Promise<void> { }
}

export namespace UndesiredModels {
	const UNDESIRED_MODELS_KEY = 'copilot.chat.nextEdits.undesiredModelIds';
	type UndesiredModelsValue = string[];

	export class Manager extends Disposable implements IUndesiredModelsManager {
		declare _serviceBrand: undefined;

		private readonly _onDidChange = this._register(new Emitter<void>());
		readonly onDidChange = this._onDidChange.event;

		private readonly _queue = new TaskQueue();

		constructor(
			@IVSCodeExtensionContext private readonly _vscodeExtensionContext: IVSCodeExtensionContext,
		) {
			super();
		}

		isUndesiredModelId(modelId: string) {
			const models = this._getModels();
			return models.includes(modelId);
		}

		addUndesiredModelId(modelId: string): Promise<void> {
			return this._queue.schedule(async () => {
				const models = this._getModels();
				if (!models.includes(modelId)) {
					models.push(modelId);
					await this._setModels(models);
					this._onDidChange.fire();
				}
			});
		}

		removeUndesiredModelId(modelId: string): Promise<void> {
			return this._queue.schedule(async () => {
				const models = this._getModels();
				const index = models.indexOf(modelId);
				if (index !== -1) {
					models.splice(index, 1);
					await this._setModels(models);
					this._onDidChange.fire();
				}
			});
		}

		private _getModels(): string[] {
			return this._vscodeExtensionContext.globalState.get<UndesiredModelsValue>(UNDESIRED_MODELS_KEY) ?? [];
		}

		private _setModels(models: string[]): Promise<void> {
			return new Promise((resolve, reject) => {
				this._vscodeExtensionContext.globalState.update(UNDESIRED_MODELS_KEY, models).then(resolve, reject);
			});
		}
	}
}
