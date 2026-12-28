/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { commands, languages } from 'vscode';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { IVSCodeExtensionContext } from '../../../platform/extContext/common/extensionContext';
import { ObservableGit } from '../../../platform/inlineEdits/common/observableGit';
import { NesHistoryContextProvider } from '../../../platform/inlineEdits/common/workspaceEditTracker/nesHistoryContextProvider';
import { ILogService } from '../../../platform/log/common/logService';
import { ITeenvaSuggestionModelService } from '../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { Disposable, IDisposable } from '../../../util/vs/base/common/lifecycle';
import { autorun, derived, derivedDisposable, observableFromEvent } from '../../../util/vs/base/common/observable';
import { join } from '../../../util/vs/base/common/path';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { IExtensionContribution } from '../../common/contributions';
import { LogContextRecorder } from './components/logContextRecorder';
import { DiagnosticsNextEditProvider } from './features/diagnosticsInlineEditProvider';
import { InlineCompletionProviderImpl } from './inlineCompletionProvider';
import { InlineEditModel } from './inlineEditModel';
import { InlineEditLogger } from './parts/inlineEditLogger';
import { VSCodeWorkspace } from './parts/vscodeWorkspace';

const useEnhancedNotebookNESContextKey = 'teenva.agent.chat.enableEnhancedNotebookNES';
const clearCacheCommandId = 'teenva.agent.debug.inlineEdit.clearCache';

/** Offers next edit suggestions while a `teenva-ai` model with an API key is set. */
export class InlineEditProviderFeatureContribution extends Disposable implements IExtensionContribution {

	private readonly _inlineEditsProviderId = this._configurationService.getExperimentBasedConfigObservable(ConfigKey.TeamInternal.InlineEditsProviderId, this._expService);
	private readonly _enableDiagnosticsProvider = this._configurationService.getExperimentBasedConfigObservable(ConfigKey.InlineEditsEnableDiagnosticsProvider, this._expService);
	private readonly _isLogFileEnabled = this._configurationService.getConfigObservable(ConfigKey.TeamInternal.InlineEditsLogContextRecorderEnabled);

	private readonly _model = observableFromEvent(this, this._suggestionModelService.onDidChangeModel, () => this._suggestionModelService.model);
	private readonly _hasModel = derived(this, reader => this._model.read(reader) !== undefined);

	private readonly _workspace = derivedDisposable(this, _reader => {
		return this._instantiationService.createInstance(VSCodeWorkspace);
	});

	constructor(
		@IVSCodeExtensionContext private readonly _vscodeExtensionContext: IVSCodeExtensionContext,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ITeenvaSuggestionModelService private readonly _suggestionModelService: ITeenvaSuggestionModelService,
		@IExperimentationService private readonly _expService: IExperimentationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		// TODO: this should be reactive to config changes
		const enableEnhancedNotebookNES = this._configurationService.getExperimentBasedConfig(ConfigKey.Advanced.UseAlternativeNESNotebookFormat, this._expService) || this._configurationService.getExperimentBasedConfig(ConfigKey.UseAlternativeNESNotebookFormat, this._expService);
		void commands.executeCommand('setContext', useEnhancedNotebookNESContextKey, enableEnhancedNotebookNES);

		this._register(this.registerProvider());
	}

	private registerProvider(): IDisposable {
		return autorun(reader => {
			// The setting `teenva.agent.nextEditSuggestions.enabled` can differ per language, so the provider checks it per request.
			if (!this._hasModel.read(reader)) { return; }

			const logger = reader.store.add(this._instantiationService.createInstance(InlineEditLogger));

			const workspace = this._workspace.read(reader);
			const git = reader.store.add(this._instantiationService.createInstance(ObservableGit));
			const historyContextProvider = new NesHistoryContextProvider(workspace, git);

			let diagnosticsProvider: DiagnosticsNextEditProvider | undefined = undefined;
			if (this._enableDiagnosticsProvider.read(reader)) {
				diagnosticsProvider = reader.store.add(this._instantiationService.createInstance(DiagnosticsNextEditProvider, workspace, git));
			}

			const model = reader.store.add(this._instantiationService.createInstance(InlineEditModel, this._inlineEditsProviderId.read(reader), workspace, historyContextProvider, diagnosticsProvider));

			const recordingDirPath = join(this._vscodeExtensionContext.globalStorageUri.fsPath, 'logContextRecordings');
			let logContextRecorder: LogContextRecorder | undefined;
			if (this._isLogFileEnabled.read(reader)) {
				logContextRecorder = reader.store.add(this._instantiationService.createInstance(LogContextRecorder, recordingDirPath, logger));
			} else {
				void LogContextRecorder.cleanupOldRecordings(recordingDirPath);
			}

			const provider = reader.store.add(this._instantiationService.createInstance(InlineCompletionProviderImpl, model, logger, logContextRecorder));

			reader.store.add(languages.registerInlineCompletionItemProvider('*', provider, {
				displayName: provider.displayName,
				yieldTo: ['completions'], // grey text at the cursor wins
				debounceDelayMs: 0, // the model configuration has the pause
				groupId: 'nes',
			}));

			reader.store.add(commands.registerCommand(clearCacheCommandId, () => {
				model.nextEditProvider.clearCache();
			}));

			this._logService.trace('[NES] provider registered');
		});
	}
}
