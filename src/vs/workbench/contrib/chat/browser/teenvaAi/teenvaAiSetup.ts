/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { ILanguageModelsConfigurationService } from '../../common/languageModelsConfiguration.js';
import { TEENVA_BUILTIN_MODEL_ID, TEENVA_BUILTIN_URL, TEENVA_VENDOR } from '../../common/teenvaAi.js';
import { captureTeenvaDialogServices, openTeenvaModelForm } from './teenvaModelDialog.js';
import { ensureTeenvaBuiltinModel, teenvaCommandSetupFormRequest } from './teenvaModelForm.js';
import './teenvaCheckpointRestore.js';
import './teenvaRuntimeModel.js';

export const TEENVA_AI_SETUP_COMMAND_ID = 'teenva.ai.setup';

const TEENVA_PROVIDER_SETTING = 'teenva.ai.provider';
const TEENVA_BASE_URL_SETTING = 'teenva.ai.baseUrl';
const TEENVA_MODEL_SETTING = 'teenva.ai.modelId';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'teenvaAi',
	title: localize('teenva.ai.config', "Teenva AI"),
	type: 'object',
	properties: {
		[TEENVA_PROVIDER_SETTING]: {
			type: 'string',
			enum: ['teenva', 'openai-compatible', 'anthropic', 'ollama'],
			enumItemLabels: [
				localize('teenva.provider.builtin', "Teenva AI"),
				localize('teenva.provider.openai', "OpenAI-compatible"),
				localize('teenva.provider.anthropic', "Anthropic"),
				localize('teenva.provider.ollama', "Ollama"),
			],
			default: 'teenva',
			description: localize('teenva.ai.provider', "Model provider used by Teenva AI. Run \"Teenva AI: Set Up Model\" to apply a change."),
		},
		[TEENVA_BASE_URL_SETTING]: {
			type: 'string',
			default: TEENVA_BUILTIN_URL,
			description: localize('teenva.ai.baseUrl', "Base URL of the Teenva AI model endpoint. Run \"Teenva AI: Set Up Model\" to apply a change."),
		},
		[TEENVA_MODEL_SETTING]: {
			type: 'string',
			default: TEENVA_BUILTIN_MODEL_ID,
			description: localize('teenva.ai.modelId', "Model id sent to the Teenva AI endpoint. Run \"Teenva AI: Set Up Model\" to apply a change."),
		},
	},
});

class TeenvaAiSetupAction extends Action2 {
	constructor() {
		super({
			id: TEENVA_AI_SETUP_COMMAND_ID,
			title: localize2('teenva.ai.setup', "Set Up Model"),
			category: localize2('teenva.ai.category', "Teenva AI"),
			f1: true,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<boolean> {
		const services = captureTeenvaDialogServices(accessor);
		return openTeenvaModelForm(services, teenvaCommandSetupFormRequest());
	}
}

class TeenvaBuiltinModelContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.teenvaBuiltinModel';

	private ensuring = false;

	constructor(
		@ILanguageModelsService private readonly languageModelsService: ILanguageModelsService,
		@ILanguageModelsConfigurationService private readonly languageModelsConfigurationService: ILanguageModelsConfigurationService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(this.languageModelsConfigurationService.onDidChangeLanguageModelGroups(() => void this.ensure()));
		this._register(this.languageModelsService.onDidChangeLanguageModelVendors(() => void this.ensure()));
		void this.ensure();
	}

	private async ensure(): Promise<void> {
		if (this.ensuring) {
			return;
		}
		this.ensuring = true;
		try {
			await this.extensionService.activateByEvent('onStartupFinished');
			await this.extensionService.activateByEvent(`onLanguageModelChatProvider:${TEENVA_VENDOR}`);
			await this.languageModelsConfigurationService.whenReady;
			await ensureTeenvaBuiltinModel(this.languageModelsService, this.languageModelsConfigurationService);
		} catch (error) {
			this.logService.warn('[Teenva AI] Could not keep the built-in model available', error);
		} finally {
			this.ensuring = false;
		}
	}
}

registerAction2(TeenvaAiSetupAction);
registerWorkbenchContribution2(TeenvaBuiltinModelContribution.ID, TeenvaBuiltinModelContribution, WorkbenchPhase.AfterRestored);
