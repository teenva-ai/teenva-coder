/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/teenvaModelDialog.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { IButton } from '../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createWorkbenchDialogOptions } from '../../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { TEENVA_VENDOR } from '../../common/teenvaAi.js';
import { ILanguageModelsConfigurationService } from '../../common/languageModelsConfiguration.js';
import { ITeenvaFormContext, ITeenvaModelFormRequest, ITeenvaModelFormServices, TEENVA_PROVIDER_PRESETS, TeenvaApiType, applyTeenvaPreset, commitTeenvaModelForm, createTeenvaFormContext, readTeenvaModelCommit, validateTeenvaForm } from './teenvaModelForm.js';

const API_TYPES: { readonly id: TeenvaApiType; readonly label: string }[] = [
	{ id: 'chat-completions', label: localize('teenva.modelDialog.api.chat', "Chat Completions") },
	{ id: 'responses', label: localize('teenva.modelDialog.api.responses', "Responses") },
	{ id: 'messages', label: localize('teenva.modelDialog.api.messages', "Messages") },
];

/** Services the model dialog needs. Capture these before the first await of an `invokeFunction` callback. */
export interface ITeenvaDialogServices extends ITeenvaModelFormServices {
	readonly notificationService: INotificationService;
	readonly layoutService: ILayoutService;
	readonly keybindingService: IKeybindingService;
	readonly hostService: IHostService;
}

export function captureTeenvaDialogServices(accessor: ServicesAccessor): ITeenvaDialogServices {
	return {
		languageModelsService: accessor.get(ILanguageModelsService),
		languageModelsConfigurationService: accessor.get(ILanguageModelsConfigurationService),
		extensionService: accessor.get(IExtensionService),
		configurationService: accessor.get(IConfigurationService),
		chatEntitlementService: accessor.get(IChatEntitlementService),
		notificationService: accessor.get(INotificationService),
		layoutService: accessor.get(ILayoutService),
		keybindingService: accessor.get(IKeybindingService),
		hostService: accessor.get(IHostService),
	};
}

/** Opens the shared model dialog. Returns whether the model was saved. */
export async function openTeenvaModelForm(services: ITeenvaDialogServices, request: ITeenvaModelFormRequest): Promise<boolean> {
	const session = new TeenvaModelFormSession(services, request);
	try {
		return await session.open();
	} finally {
		session.dispose();
	}
}

class TeenvaModelFormSession {
	private readonly disposables = new DisposableStore();
	private readonly languageModelsService: ILanguageModelsService;
	private readonly languageModelsConfigurationService: ILanguageModelsConfigurationService;
	private readonly extensionService: IExtensionService;
	private readonly configurationService: IConfigurationService;
	private readonly chatEntitlementService: IChatEntitlementService;
	private readonly notificationService: INotificationService;
	private readonly layoutService: ILayoutService;
	private readonly keybindingService: IKeybindingService;
	private readonly hostService: IHostService;

	private context: ITeenvaFormContext | undefined;
	private saveButton: IButton | undefined;
	private writing = false;
	private providerSelect: HTMLSelectElement | undefined;
	private groupNameInput: HTMLInputElement | undefined;
	private apiKeyInput: HTMLInputElement | undefined;
	private apiTypeSelect: HTMLSelectElement | undefined;
	private modelIdInput: HTMLInputElement | undefined;
	private nameInput: HTMLInputElement | undefined;
	private urlInput: HTMLInputElement | undefined;
	private toolCallingInput: HTMLInputElement | undefined;
	private visionInput: HTMLInputElement | undefined;
	private maxInputTokensInput: HTMLInputElement | undefined;
	private maxOutputTokensInput: HTMLInputElement | undefined;
	private message: HTMLElement | undefined;

	constructor(
		services: ITeenvaDialogServices,
		private readonly request: ITeenvaModelFormRequest,
	) {
		this.languageModelsService = services.languageModelsService;
		this.languageModelsConfigurationService = services.languageModelsConfigurationService;
		this.extensionService = services.extensionService;
		this.configurationService = services.configurationService;
		this.chatEntitlementService = services.chatEntitlementService;
		this.notificationService = services.notificationService;
		this.layoutService = services.layoutService;
		this.keybindingService = services.keybindingService;
		this.hostService = services.hostService;
	}

	dispose(): void {
		this.disposables.dispose();
	}

	async open(): Promise<boolean> {
		await this.extensionService.activateByEvent('onStartupFinished');
		await this.extensionService.activateByEvent(`onLanguageModelChatProvider:${TEENVA_VENDOR}`);
		await this.languageModelsConfigurationService.whenReady;
		const groups = this.languageModelsConfigurationService.getLanguageModelsProviderGroups();
		if (this.request.mode.kind === 'edit-model' || this.request.mode.kind === 'add-model') {
			const groupName = this.request.mode.groupName;
			if (!groups.some(group => group.vendor === TEENVA_VENDOR && group.name === groupName)) {
				this.notificationService.notify({
					severity: Severity.Error,
					message: localize('teenva.modelDialog.missingGroup', "That model group is no longer available."),
				});
				return false;
			}
		}

		this.context = createTeenvaFormContext(this.request, groups);
		const dialog = this.disposables.add(new Dialog(
			this.layoutService.activeContainer,
			this.request.title,
			[this.request.confirmLabel, localize('teenva.modelDialog.cancel', "Cancel")],
			createWorkbenchDialogOptions({
				type: 'none',
				icon: Codicon.robot,
				cancelId: 1,
				extraClasses: ['teenva-model-dialog'],
				renderBody: container => this.render(container),
				buttonOptions: [{
					styleButton: button => {
						this.saveButton = button;
						this.refreshValidity();
					},
				}],
			}, this.keybindingService, this.layoutService, this.hostService),
		));

		const shown = dialog.show();
		this.focusFirst();
		const result = await shown;
		this.readInputs();
		dialog.dispose();
		if (result.button !== 0 || !this.context) {
			return false;
		}
		const commit = readTeenvaModelCommit(this.context);
		if (!commit) {
			return false;
		}
		try {
			await commitTeenvaModelForm({
				languageModelsService: this.languageModelsService,
				languageModelsConfigurationService: this.languageModelsConfigurationService,
				extensionService: this.extensionService,
				configurationService: this.configurationService,
				chatEntitlementService: this.chatEntitlementService,
			}, commit);
			if (this.request.notifyOnSave) {
				this.notificationService.notify({
					severity: Severity.Info,
					message: localize('teenva.modelDialog.saved', "Saved {0}.", commit.model.name),
				});
			}
			return true;
		} catch (error) {
			this.notificationService.notify({
				severity: Severity.Error,
				message: localize('teenva.modelDialog.failed', "Teenva AI could not save this model. {0}", error instanceof Error ? error.message : String(error)),
			});
			return false;
		}
	}

	private render(container: HTMLElement): void {
		const context = this.context;
		if (!context) {
			return;
		}
		const form = append(container, $('.teenva-model-form'));
		append(form, $('p.teenva-model-hint', undefined, this.request.description));

		if (context.allowProviderChoice) {
			this.providerSelect = this.fieldSelect(form, localize('teenva.modelDialog.provider', "Provider"), TEENVA_PROVIDER_PRESETS.map(preset => ({ id: preset.id, label: preset.label })));
			this.providerSelect.value = context.draft.presetId;
			this.providerSelect.addEventListener('change', () => {
				if (!this.context || this.writing) {
					return;
				}
				applyTeenvaPreset(this.context, this.providerSelect!.value);
				this.writeInputs();
				this.refreshValidity();
			});
		}

		this.groupNameInput = this.fieldInput(form, localize('teenva.modelDialog.groupName', "Group name"), 'text');
		this.apiKeyInput = this.fieldInput(form, localize('teenva.modelDialog.apiKey', "API key"), 'password');
		this.apiKeyInput.autocomplete = 'off';
		this.apiTypeSelect = this.fieldSelect(form, localize('teenva.modelDialog.apiType', "API type"), API_TYPES);
		this.modelIdInput = this.fieldInput(form, localize('teenva.modelDialog.modelId', "Model id"), 'text');
		this.nameInput = this.fieldInput(form, localize('teenva.modelDialog.displayName', "Display name"), 'text');
		this.urlInput = this.fieldInput(form, localize('teenva.modelDialog.url', "URL"), 'text');

		const checks = append(form, $('.teenva-model-checks'));
		this.toolCallingInput = this.checkbox(checks, localize('teenva.modelDialog.toolCalling', "Tool calling"));
		this.visionInput = this.checkbox(checks, localize('teenva.modelDialog.vision', "Vision"));

		const tokens = append(form, $('.teenva-model-row'));
		this.maxInputTokensInput = this.fieldInput(tokens, localize('teenva.modelDialog.maxInput', "Max input tokens"), 'text');
		this.maxOutputTokensInput = this.fieldInput(tokens, localize('teenva.modelDialog.maxOutput', "Max output tokens"), 'text');
		this.maxInputTokensInput.inputMode = 'numeric';
		this.maxOutputTokensInput.inputMode = 'numeric';

		this.message = append(form, $('p.teenva-model-message', { role: 'status' }));
		form.addEventListener('keydown', event => {
			if (event.key !== 'Enter' || !this.context || validateTeenvaForm(this.context)) {
				return;
			}
			event.preventDefault();
			if (this.saveButton) {
				this.saveButton.enabled = true;
				this.saveButton.element.click();
			}
		});
		this.writeInputs();
	}

	private fieldInput(parent: HTMLElement, label: string, type: 'text' | 'password'): HTMLInputElement {
		const field = append(parent, $('label'));
		append(field, $('span', undefined, label));
		const input = append(field, $<HTMLInputElement>('input', { type }));
		input.addEventListener('input', () => this.onEdit());
		return input;
	}

	private fieldSelect(parent: HTMLElement, label: string, options: readonly { id: string; label: string }[]): HTMLSelectElement {
		const field = append(parent, $('label'));
		append(field, $('span', undefined, label));
		const select = append(field, $<HTMLSelectElement>('select'));
		for (const option of options) {
			append(select, $<HTMLOptionElement>('option', { value: option.id }, option.label));
		}
		select.addEventListener('change', () => this.onEdit());
		return select;
	}

	private checkbox(parent: HTMLElement, label: string): HTMLInputElement {
		const field = append(parent, $('label.teenva-model-check'));
		const input = append(field, $<HTMLInputElement>('input', { type: 'checkbox' }));
		append(field, $('span', undefined, label));
		input.addEventListener('change', () => this.onEdit());
		return input;
	}

	private onEdit(): void {
		if (this.writing) {
			return;
		}
		this.readInputs();
		this.refreshValidity();
	}

	private readInputs(): void {
		const draft = this.context?.draft;
		if (!draft) {
			return;
		}
		if (this.providerSelect) {
			draft.presetId = this.providerSelect.value;
		}
		draft.groupName = this.groupNameInput?.value ?? draft.groupName;
		draft.apiKey = this.apiKeyInput?.value ?? '';
		draft.apiType = (this.apiTypeSelect?.value as TeenvaApiType) || draft.apiType;
		draft.modelId = this.modelIdInput?.value ?? draft.modelId;
		draft.name = this.nameInput?.value ?? draft.name;
		draft.url = this.urlInput?.value ?? draft.url;
		draft.toolCalling = !!this.toolCallingInput?.checked;
		draft.vision = !!this.visionInput?.checked;
		draft.maxInputTokens = this.maxInputTokensInput?.value ?? draft.maxInputTokens;
		draft.maxOutputTokens = this.maxOutputTokensInput?.value ?? draft.maxOutputTokens;
	}

	private writeInputs(): void {
		const context = this.context;
		if (!context) {
			return;
		}
		const draft = context.draft;
		this.writing = true;
		try {
			if (this.groupNameInput) {
				this.groupNameInput.value = draft.groupName;
				this.groupNameInput.disabled = context.groupNameLocked;
			}
			if (this.apiKeyInput) {
				this.apiKeyInput.value = draft.apiKey;
				this.apiKeyInput.placeholder = context.hasExistingKey
					? localize('teenva.modelDialog.keepKey', "Leave blank to keep the current API key")
					: localize('teenva.modelDialog.pasteKey', "Paste your API key");
			}
			if (this.apiTypeSelect) {
				this.apiTypeSelect.value = draft.apiType;
			}
			if (this.modelIdInput) {
				this.modelIdInput.value = draft.modelId;
				this.modelIdInput.disabled = context.lockIdentity;
			}
			if (this.nameInput) {
				this.nameInput.value = draft.name;
			}
			if (this.urlInput) {
				this.urlInput.value = draft.url;
				this.urlInput.disabled = context.lockIdentity;
			}
			if (this.toolCallingInput) {
				this.toolCallingInput.checked = draft.toolCalling;
			}
			if (this.visionInput) {
				this.visionInput.checked = draft.vision;
			}
			if (this.maxInputTokensInput) {
				this.maxInputTokensInput.value = draft.maxInputTokens;
			}
			if (this.maxOutputTokensInput) {
				this.maxOutputTokensInput.value = draft.maxOutputTokens;
			}
		} finally {
			this.writing = false;
		}
	}

	private refreshValidity(): void {
		if (!this.context) {
			return;
		}
		const message = validateTeenvaForm(this.context);
		if (this.message) {
			this.message.textContent = message ?? '';
		}
		if (this.saveButton) {
			this.saveButton.enabled = !message;
		}
	}

	private focusFirst(): void {
		const fields = [
			this.providerSelect,
			this.groupNameInput,
			this.apiKeyInput,
			this.apiTypeSelect,
			this.modelIdInput,
			this.nameInput,
			this.urlInput,
			this.toolCallingInput,
			this.visionInput,
			this.maxInputTokensInput,
			this.maxOutputTokensInput,
		];
		for (const field of fields) {
			if (field && !field.disabled) {
				field.focus();
				return;
			}
		}
	}
}
