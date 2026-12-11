/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/teenvaModelDialog.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { IButton } from '../../../../../base/browser/ui/button/button.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IJSONSchema } from '../../../../../base/common/jsonSchema.js';
import { localize } from '../../../../../nls.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { Severity } from '../../../../../platform/notification/common/notification.js';
import { createWorkbenchDialogOptions } from '../../../../browser/parts/dialogs/dialog.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, getLanguageModelProviderDisplayName, getLanguageModelSecretStorageKey } from '../../common/languageModels.js';
import { ILanguageModelsProviderGroup } from '../../common/languageModelsConfiguration.js';
import { TEENVA_VENDOR } from '../../common/teenvaAi.js';
import { teenvaChatModelFormRequest } from './teenvaModelForm.js';
import { ITeenvaDialogServices, captureTeenvaDialogServices, openTeenvaModelForm } from './teenvaModelDialog.js';

export interface IModelConfigurationServices extends ITeenvaDialogServices {
	readonly secretStorageService: ISecretStorageService;
}

export function captureModelConfigurationServices(accessor: ServicesAccessor): IModelConfigurationServices {
	return {
		...captureTeenvaDialogServices(accessor),
		secretStorageService: accessor.get(ISecretStorageService),
	};
}

let pendingConfigurationPrompt: Promise<boolean> | undefined;

/**
 * When the selected model belongs to a provider group that is missing required
 * settings, asks for them. Returns whether the chat send should continue.
 * Cancel leaves the draft in the input.
 */
export async function promptIfSelectedModelNeedsConfiguration(services: IModelConfigurationServices, model: ILanguageModelChatMetadataAndIdentifier | undefined): Promise<boolean> {
	if (!model) {
		return true;
	}
	try {
		const gap = await findConfigurationGap(services, model);
		if (!gap) {
			return true;
		}
		if (!pendingConfigurationPrompt) {
			const modelsChanged = Event.toPromise(Event.once(services.languageModelsService.onDidChangeLanguageModels));
			pendingConfigurationPrompt = (async () => {
				try {
					const saved = gap.kind === 'customendpoint'
						? await openTeenvaModelForm(services, teenvaChatModelFormRequest(gap.group.name, gap.modelId, gap.modelName))
						: await openProviderConfigurationForm(services, gap);
					if (!saved) {
						return false;
					}
					await Promise.race([modelsChanged, timeout(1500)]);
					return true;
				} finally {
					modelsChanged.cancel();
					pendingConfigurationPrompt = undefined;
				}
			})();
		}
		return pendingConfigurationPrompt;
	} catch (error) {
		services.notificationService.notify({
			severity: Severity.Error,
			message: localize('teenva.modelConfig.failed', "The model settings could not be opened. {0}", error instanceof Error ? error.message : String(error)),
		});
		return false;
	}
}

type ConfigurationGap = {
	readonly kind: 'customendpoint' | 'provider';
	readonly group: ILanguageModelsProviderGroup;
	readonly schema: IJSONSchema;
	readonly modelId: string;
	readonly modelName: string;
	readonly missingKeys: readonly string[];
};

async function findConfigurationGap(services: IModelConfigurationServices, model: ILanguageModelChatMetadataAndIdentifier): Promise<ConfigurationGap | undefined> {
	const identifier = configurationIdentifier(model);
	if (!identifier) {
		return undefined;
	}
	await services.languageModelsConfigurationService.whenReady;
	const located = locateProviderGroup(services.languageModelsConfigurationService.getLanguageModelsProviderGroups(), identifier);
	if (!located) {
		return undefined;
	}
	const schema = vendorSchema(services.languageModelsService, located.group.vendor);
	if (!schema?.properties) {
		return undefined;
	}
	const missingKeys: string[] = [];
	for (const key of Object.keys(schema.properties)) {
		const property = asPropertySchema(schema.properties[key]);
		if (!property || !blocksSend(key, property, schema)) {
			continue;
		}
		if (await storedValueMissing(services, located.group, key, property)) {
			missingKeys.push(key);
		}
	}
	if (located.group.vendor === TEENVA_VENDOR && customEndpointModelIncomplete(located.group, located.modelId)) {
		if (!missingKeys.includes('models')) {
			missingKeys.push('models');
		}
	}
	if (!missingKeys.length) {
		return undefined;
	}
	return {
		kind: located.group.vendor === TEENVA_VENDOR ? 'customendpoint' : 'provider',
		group: located.group,
		schema,
		modelId: located.modelId,
		modelName: model.metadata.name || located.modelId,
		missingKeys,
	};
}

function configurationIdentifier(model: ILanguageModelChatMetadataAndIdentifier): string | undefined {
	if (model.metadata.byokModelIdentifier) {
		return model.metadata.byokModelIdentifier;
	}
	const identifier = model.identifier;
	const colon = identifier.indexOf(':');
	if (colon > 0) {
		const rest = identifier.slice(colon + 1);
		if (rest.includes('/')) {
			return rest;
		}
	}
	return identifier.includes('/') ? identifier : undefined;
}

function locateProviderGroup(groups: readonly ILanguageModelsProviderGroup[], identifier: string): { group: ILanguageModelsProviderGroup; modelId: string } | undefined {
	let best: { group: ILanguageModelsProviderGroup; modelId: string; nameLength: number } | undefined;
	for (const group of groups) {
		const prefix = `${group.vendor}/${group.name}/`;
		if (!identifier.startsWith(prefix)) {
			continue;
		}
		if (!best || group.name.length > best.nameLength) {
			best = { group, modelId: identifier.slice(prefix.length), nameLength: group.name.length };
		}
	}
	if (best) {
		return best;
	}
	const slash = identifier.indexOf('/');
	if (slash <= 0) {
		return undefined;
	}
	const vendor = identifier.slice(0, slash);
	const modelId = identifier.slice(slash + 1);
	const sameVendor = groups.filter(group => group.vendor === vendor);
	const matched = sameVendor.find(group => groupModels(group).some(entry => entry.id === modelId));
	const group = matched ?? (sameVendor.length === 1 ? sameVendor[0] : undefined);
	return group ? { group, modelId } : undefined;
}

function vendorSchema(languageModelsService: ILanguageModelsService, vendor: string): IJSONSchema | undefined {
	const configuration = languageModelsService.getVendors().find(entry => entry.vendor === vendor)?.configuration;
	if (!configuration || configuration['type'] !== 'object' || !configuration['properties']) {
		return undefined;
	}
	return configuration as IJSONSchema;
}

function asPropertySchema(property: IJSONSchema | boolean | undefined): IJSONSchema | undefined {
	return property && typeof property === 'object' ? property : undefined;
}

function blocksSend(key: string, property: IJSONSchema, schema: IJSONSchema): boolean {
	if (!isPromptable(property)) {
		return false;
	}
	if (schema.required?.includes(key)) {
		return true;
	}
	return !!property.secret && typeof property.minLength === 'number' && property.minLength >= 1;
}

function isPromptable(property: IJSONSchema): boolean {
	const type = Array.isArray(property.type) ? property.type[0] : property.type;
	return type === 'string' || type === 'boolean' || type === 'number' || type === 'integer' || !!property.enum;
}

async function storedValueMissing(services: IModelConfigurationServices, group: ILanguageModelsProviderGroup, key: string, property: IJSONSchema): Promise<boolean> {
	if (property.secret) {
		if (key === 'apiKey') {
			const apiKey = await services.languageModelsService.resolveLanguageModelsProviderGroupApiKey(group.vendor, group.name);
			return !apiKey?.trim();
		}
		const secretKey = getLanguageModelSecretStorageKey(group[key]);
		const stored = secretKey ? await services.secretStorageService.get(secretKey) : undefined;
		return !stored?.trim();
	}
	const value = group[key];
	if (typeof value === 'boolean' || typeof value === 'number') {
		return false;
	}
	return typeof value !== 'string' || !value.trim();
}

function customEndpointModelIncomplete(group: ILanguageModelsProviderGroup, modelId: string): boolean {
	const model = groupModels(group).find(entry => entry.id === modelId);
	if (!model) {
		return true;
	}
	if (!model.name.trim() || !/^https?:\/\/.+/i.test(model.url)) {
		return true;
	}
	if (typeof model.toolCalling !== 'boolean' || typeof model.vision !== 'boolean' || typeof model.maxOutputTokens !== 'number') {
		return true;
	}
	return typeof model.maxInputTokens !== 'number' && typeof model.contextWindow !== 'number';
}

function groupModels(group: ILanguageModelsProviderGroup | undefined): readonly { id: string; name: string; url: string; toolCalling?: boolean; vision?: boolean; maxInputTokens?: number; maxOutputTokens?: number; contextWindow?: number }[] {
	const models = group?.['models'];
	if (!Array.isArray(models)) {
		return [];
	}
	const result = [];
	for (const entry of models) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const record = entry as Record<string, unknown>;
		if (typeof record.id !== 'string') {
			continue;
		}
		result.push({
			id: record.id,
			name: typeof record.name === 'string' ? record.name : '',
			url: typeof record.url === 'string' ? record.url : '',
			toolCalling: typeof record.toolCalling === 'boolean' ? record.toolCalling : undefined,
			vision: typeof record.vision === 'boolean' ? record.vision : undefined,
			maxInputTokens: typeof record.maxInputTokens === 'number' ? record.maxInputTokens : undefined,
			maxOutputTokens: typeof record.maxOutputTokens === 'number' ? record.maxOutputTokens : undefined,
			contextWindow: typeof record.contextWindow === 'number' ? record.contextWindow : undefined,
		});
	}
	return result;
}

interface IConfigField {
	readonly key: string;
	readonly label: string;
	readonly kind: 'text' | 'password' | 'boolean' | 'enum' | 'number';
	readonly required: boolean;
	readonly keepSecret: boolean;
	readonly options: readonly { id: string; label: string }[];
	value: string;
	checked: boolean;
	input?: HTMLInputElement;
	select?: HTMLSelectElement;
}

async function openProviderConfigurationForm(services: IModelConfigurationServices, gap: ConfigurationGap): Promise<boolean> {
	const fields = await buildFields(services, gap);
	if (!fields.length) {
		return false;
	}
	const session = new ProviderConfigurationSession(services, gap, fields);
	try {
		return await session.open();
	} finally {
		session.dispose();
	}
}

async function buildFields(services: IModelConfigurationServices, gap: ConfigurationGap): Promise<IConfigField[]> {
	const properties = gap.schema.properties ?? {};
	const fields: IConfigField[] = [];
	for (const key of Object.keys(properties)) {
		const property = asPropertySchema(properties[key]);
		if (!property || !isPromptable(property)) {
			continue;
		}
		const type = Array.isArray(property.type) ? property.type[0] : property.type;
		const options = enumOptions(property);
		const kind: IConfigField['kind'] = property.secret ? 'password' : options.length ? 'enum' : type === 'boolean' ? 'boolean' : type === 'number' || type === 'integer' ? 'number' : 'text';
		const keepSecret = kind === 'password' && !await storedValueMissing(services, gap.group, key, property);
		const stored = gap.group[key];
		fields.push({
			key,
			label: typeof property.title === 'string' ? property.title : key,
			kind,
			required: blocksSend(key, property, gap.schema),
			keepSecret,
			options,
			value: kind === 'password' ? '' : typeof stored === 'string' || typeof stored === 'number' ? String(stored) : typeof property.default === 'string' || typeof property.default === 'number' ? String(property.default) : options[0]?.id ?? '',
			checked: typeof stored === 'boolean' ? stored : property.default === true,
		});
	}
	return fields;
}

function enumOptions(property: IJSONSchema): { id: string; label: string }[] {
	if (!property.enum?.length) {
		return [];
	}
	const labels = (property as { enumItemLabels?: string[] }).enumItemLabels;
	return property.enum.filter((value): value is string => typeof value === 'string').map((id, index) => ({ id, label: labels?.[index] || id }));
}

class ProviderConfigurationSession {
	private readonly disposables = new DisposableStore();
	private saveButton: IButton | undefined;
	private message: HTMLElement | undefined;

	constructor(
		private readonly services: IModelConfigurationServices,
		private readonly gap: ConfigurationGap,
		private readonly fields: IConfigField[],
	) { }

	dispose(): void {
		this.disposables.dispose();
	}

	async open(): Promise<boolean> {
		const vendorName = getLanguageModelProviderDisplayName(this.services.languageModelsService, this.gap.group.vendor);
		const dialog = this.disposables.add(new Dialog(
			this.services.layoutService.activeContainer,
			localize('teenva.modelConfig.title', "Set up {0}", vendorName),
			[localize('teenva.modelDialog.continue', "Continue"), localize('teenva.modelDialog.cancel', "Cancel")],
			createWorkbenchDialogOptions({
				type: 'none',
				icon: Codicon.robot,
				cancelId: 1,
				extraClasses: ['teenva-model-dialog'],
				renderBody: container => this.render(container, vendorName),
				buttonOptions: [{
					styleButton: button => {
						this.saveButton = button;
						this.refreshValidity();
					},
				}],
			}, this.services.keybindingService, this.services.layoutService, this.services.hostService),
		));
		const shown = dialog.show();
		this.fields[0]?.input?.focus();
		this.fields[0]?.select?.focus();
		const result = await shown;
		if (result.button !== 0 || this.validationMessage()) {
			return false;
		}
		try {
			await this.save();
			return true;
		} catch (error) {
			this.services.notificationService.notify({
				severity: Severity.Error,
				message: localize('teenva.modelConfig.saveFailed', "Could not save the settings for {0}. {1}", vendorName, error instanceof Error ? error.message : String(error)),
			});
			return false;
		}
	}

	private render(container: HTMLElement, vendorName: string): void {
		const form = append(container, $('.teenva-model-form'));
		append(form, $('p.teenva-model-hint', undefined, localize('teenva.modelConfig.description', "{0} is selected and needs its {1} settings before this chat can start.", this.gap.modelName, vendorName)));
		for (const field of this.fields) {
			if (field.kind === 'boolean') {
				const label = append(form, $('label.teenva-model-check'));
				const input = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
				input.checked = field.checked;
				append(label, $('span', undefined, field.label));
				field.input = input;
				input.addEventListener('change', () => {
					field.checked = input.checked;
					this.refreshValidity();
				});
				continue;
			}
			if (field.kind === 'enum') {
				const label = append(form, $('label'));
				append(label, $('span', undefined, field.label));
				const select = append(label, $<HTMLSelectElement>('select'));
				for (const option of field.options) {
					append(select, $<HTMLOptionElement>('option', { value: option.id }, option.label));
				}
				select.value = field.value;
				field.select = select;
				select.addEventListener('change', () => {
					field.value = select.value;
					this.refreshValidity();
				});
				continue;
			}
			const label = append(form, $('label'));
			append(label, $('span', undefined, field.label));
			const input = append(label, $<HTMLInputElement>('input', { type: field.kind === 'password' ? 'password' : 'text' }));
			input.autocomplete = 'off';
			input.value = field.value;
			if (field.kind === 'number') {
				input.inputMode = 'numeric';
			}
			if (field.keepSecret) {
				input.placeholder = localize('teenva.modelDialog.keepKey', "Leave blank to keep the current API key");
			}
			field.input = input;
			input.addEventListener('input', () => {
				field.value = input.value;
				this.refreshValidity();
			});
		}
		this.message = append(form, $('p.teenva-model-message', { role: 'status' }));
		form.addEventListener('keydown', event => {
			if (event.key !== 'Enter' || this.validationMessage()) {
				return;
			}
			event.preventDefault();
			if (this.saveButton) {
				this.saveButton.enabled = true;
				this.saveButton.element.click();
			}
		});
		this.refreshValidity();
	}

	private validationMessage(): string | undefined {
		for (const field of this.fields) {
			if (field.kind === 'boolean' || field.kind === 'enum') {
				continue;
			}
			const value = field.value.trim();
			if (!value && field.keepSecret) {
				continue;
			}
			if (field.required && !value) {
				return localize('teenva.modelConfig.required', "Enter {0}.", field.label);
			}
			if (field.kind === 'number' && value && !Number.isFinite(Number(value))) {
				return localize('teenva.modelConfig.number', "{0} must be a number.", field.label);
			}
		}
		return undefined;
	}

	private refreshValidity(): void {
		const message = this.validationMessage();
		if (this.message) {
			this.message.textContent = message ?? '';
		}
		if (this.saveButton) {
			this.saveButton.enabled = !message;
		}
	}

	private async save(): Promise<void> {
		await this.services.extensionService.activateByEvent(`onLanguageModelChatProvider:${this.gap.group.vendor}`);
		const next: ILanguageModelsProviderGroup = { ...this.gap.group };
		let apiKey: string | undefined;
		let changedPlain = false;
		for (const field of this.fields) {
			if (field.kind === 'password') {
				const value = field.value.trim();
				if (field.key === 'apiKey' && value) {
					apiKey = value;
				}
				continue;
			}
			if (field.kind === 'boolean') {
				if (next[field.key] !== field.checked) {
					next[field.key] = field.checked;
					changedPlain = true;
				}
				continue;
			}
			const value = field.value.trim();
			if (!value) {
				continue;
			}
			const stored = field.kind === 'number' ? Number(value) : value;
			if (next[field.key] !== stored) {
				next[field.key] = stored;
				changedPlain = true;
			}
		}
		if (changedPlain) {
			await this.services.languageModelsConfigurationService.updateLanguageModelsProviderGroup(this.gap.group, next);
		}
		if (apiKey) {
			await this.services.languageModelsService.updateLanguageModelsProviderGroupApiKey(this.gap.group.vendor, this.gap.group.name, apiKey);
		}
	}
}
