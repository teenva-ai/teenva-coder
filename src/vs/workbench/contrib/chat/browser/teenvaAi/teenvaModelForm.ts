/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStringDictionary } from '../../../../../base/common/collections.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { ILanguageModelsConfigurationService, ILanguageModelsProviderGroup } from '../../common/languageModelsConfiguration.js';
import { ITeenvaModelLimits, TEENVA_BUILTIN_GROUP_NAME, TEENVA_BUILTIN_MODEL_ID, TEENVA_BUILTIN_URL, TEENVA_VENDOR, isTeenvaBuiltinProviderGroup, teenvaBuiltinConfiguration, teenvaBuiltinGroupIsIntact } from '../../common/teenvaAi.js';

export type TeenvaApiType = 'chat-completions' | 'responses' | 'messages';

export type TeenvaModelFormMode =
	| { readonly kind: 'setup'; readonly allowProviderChoice: boolean }
	| { readonly kind: 'add-group' }
	| { readonly kind: 'add-model'; readonly groupName: string }
	| { readonly kind: 'edit-model'; readonly groupName: string; readonly modelId: string };

/** What the shared model dialog asks for. */
export interface ITeenvaModelFormRequest {
	readonly title: string;
	readonly description: string;
	readonly confirmLabel: string;
	readonly notifyOnSave: boolean;
	readonly mode: TeenvaModelFormMode;
}

export interface ITeenvaProviderPreset {
	readonly id: string;
	readonly label: string;
	readonly groupName: string;
	readonly modelId: string;
	readonly name: string;
	readonly url: string;
	readonly apiType: TeenvaApiType;
	readonly apiKeyOptional: boolean;
	readonly lockIdentity: boolean;
}

export const TEENVA_PROVIDER_PRESETS: readonly ITeenvaProviderPreset[] = [
	{
		id: 'teenva',
		label: localize('teenva.provider.builtin', "Teenva AI"),
		groupName: TEENVA_BUILTIN_GROUP_NAME,
		modelId: TEENVA_BUILTIN_MODEL_ID,
		name: TEENVA_BUILTIN_GROUP_NAME,
		url: TEENVA_BUILTIN_URL,
		apiType: 'chat-completions',
		apiKeyOptional: false,
		lockIdentity: true,
	},
	{
		id: 'openai-compatible',
		label: localize('teenva.provider.openai', "OpenAI-compatible"),
		groupName: localize('teenva.provider.openai', "OpenAI-compatible"),
		modelId: 'gpt-4o-mini',
		name: 'gpt-4o-mini',
		url: 'https://api.openai.com/v1/chat/completions',
		apiType: 'chat-completions',
		apiKeyOptional: false,
		lockIdentity: false,
	},
	{
		id: 'anthropic',
		label: localize('teenva.provider.anthropic', "Anthropic"),
		groupName: localize('teenva.provider.anthropic', "Anthropic"),
		modelId: 'claude-sonnet-4-5',
		name: 'claude-sonnet-4-5',
		url: 'https://api.anthropic.com/v1/messages',
		apiType: 'messages',
		apiKeyOptional: false,
		lockIdentity: false,
	},
	{
		id: 'ollama',
		label: localize('teenva.provider.ollama', "Ollama"),
		groupName: localize('teenva.provider.ollama', "Ollama"),
		modelId: 'llama3.2',
		name: 'llama3.2',
		url: 'http://localhost:11434/v1/chat/completions',
		apiType: 'chat-completions',
		apiKeyOptional: true,
		lockIdentity: false,
	},
];

const KNOWN_PROVIDER_SETTINGS = new Set(TEENVA_PROVIDER_PRESETS.map(preset => preset.id));

/** The form shown before a chat send when this custom-endpoint model is missing settings. */
export function teenvaChatModelFormRequest(groupName: string, modelId: string, modelName: string): ITeenvaModelFormRequest {
	if (isTeenvaBuiltinProviderGroup(TEENVA_VENDOR, groupName) && modelId === TEENVA_BUILTIN_MODEL_ID) {
		return teenvaChatSetupFormRequest();
	}
	return {
		title: localize('teenva.modelDialog.configureTitle', "Set up {0}", modelName),
		description: localize('teenva.modelDialog.chatModelDescription', "{0} needs its settings before this chat can start.", modelName),
		confirmLabel: localize('teenva.modelDialog.continue', "Continue"),
		notifyOnSave: false,
		mode: { kind: 'edit-model', groupName, modelId },
	};
}

export function teenvaChatSetupFormRequest(): ITeenvaModelFormRequest {
	return {
		title: localize('teenva.modelDialog.setupTitle', "Set up Teenva AI"),
		description: localize('teenva.modelDialog.chatDescription', "teenva-ai is selected and needs an API key before this chat can start."),
		confirmLabel: localize('teenva.modelDialog.continue', "Continue"),
		notifyOnSave: false,
		mode: { kind: 'setup', allowProviderChoice: false },
	};
}

export function teenvaCommandSetupFormRequest(): ITeenvaModelFormRequest {
	return {
		title: localize('teenva.modelDialog.setupTitle', "Set up Teenva AI"),
		description: localize('teenva.modelDialog.setupDescription', "Choose a provider and enter the model settings. No sign-in is required."),
		confirmLabel: localize('teenva.modelDialog.save', "Save"),
		notifyOnSave: true,
		mode: { kind: 'setup', allowProviderChoice: true },
	};
}

export function teenvaAddGroupFormRequest(): ITeenvaModelFormRequest {
	return {
		title: localize('teenva.modelDialog.addTitle', "Add model"),
		description: localize('teenva.modelDialog.addDescription', "Enter the model settings. The built-in Teenva AI model stays in the list."),
		confirmLabel: localize('teenva.modelDialog.add', "Add Model"),
		notifyOnSave: true,
		mode: { kind: 'add-group' },
	};
}

export function teenvaAddModelFormRequest(groupName: string): ITeenvaModelFormRequest {
	return {
		title: localize('teenva.modelDialog.addTitle', "Add model"),
		description: localize('teenva.modelDialog.addToGroup', "Add a model to {0}.", groupName),
		confirmLabel: localize('teenva.modelDialog.add', "Add Model"),
		notifyOnSave: true,
		mode: { kind: 'add-model', groupName },
	};
}

export function teenvaEditModelFormRequest(groupName: string, modelId: string): ITeenvaModelFormRequest {
	return {
		title: localize('teenva.modelDialog.editTitle', "Model settings"),
		description: localize('teenva.modelDialog.editDescription', "Edit the settings for this model."),
		confirmLabel: localize('teenva.modelDialog.save', "Save"),
		notifyOnSave: true,
		mode: { kind: 'edit-model', groupName, modelId },
	};
}

export interface ITeenvaModelDraft {
	presetId: string;
	groupName: string;
	apiKey: string;
	apiType: TeenvaApiType;
	modelId: string;
	name: string;
	url: string;
	toolCalling: boolean;
	vision: boolean;
	maxInputTokens: string;
	maxOutputTokens: string;
}

/** Mutable form state the dialog reads and writes. */
export interface ITeenvaFormContext {
	readonly request: ITeenvaModelFormRequest;
	readonly groups: readonly ILanguageModelsProviderGroup[];
	readonly draft: ITeenvaModelDraft;
	allowProviderChoice: boolean;
	groupNameLocked: boolean;
	lockIdentity: boolean;
	apiKeyOptional: boolean;
	hasExistingKey: boolean;
	originalModelId?: string;
}

export interface ITeenvaModelCommit {
	readonly presetId: string;
	readonly intent: 'builtin' | 'create-group' | 'add-model' | 'edit-model';
	readonly groupName: string;
	readonly originalModelId?: string;
	readonly apiKey: string;
	readonly apiType: TeenvaApiType;
	readonly model: {
		readonly id: string;
		readonly name: string;
		readonly url: string;
		readonly apiType: TeenvaApiType;
		readonly toolCalling: boolean;
		readonly vision: boolean;
		readonly maxInputTokens: number;
		readonly maxOutputTokens: number;
	};
}

export interface ITeenvaModelFormServices {
	readonly languageModelsService: ILanguageModelsService;
	readonly languageModelsConfigurationService: ILanguageModelsConfigurationService;
	readonly extensionService: IExtensionService;
	readonly configurationService: IConfigurationService;
	readonly chatEntitlementService: IChatEntitlementService;
}

export function createTeenvaFormContext(request: ITeenvaModelFormRequest, groups: readonly ILanguageModelsProviderGroup[]): ITeenvaFormContext {
	if (request.mode.kind === 'edit-model') {
		const mode = request.mode;
		const group = findVendorGroup(groups, mode.groupName);
		const model = groupModels(group).find(entry => entry.id === mode.modelId);
		const lockIdentity = !!group && isTeenvaBuiltinProviderGroup(group.vendor, group.name) && mode.modelId === TEENVA_BUILTIN_MODEL_ID;
		return {
			request,
			groups,
			allowProviderChoice: false,
			groupNameLocked: true,
			lockIdentity,
			apiKeyOptional: hasKey(group),
			hasExistingKey: hasKey(group),
			originalModelId: mode.modelId,
			draft: draftFromModel(lockIdentity ? 'teenva' : 'custom', mode.groupName, model, {
				id: lockIdentity ? TEENVA_BUILTIN_MODEL_ID : mode.modelId,
				name: mode.modelId,
				url: lockIdentity ? TEENVA_BUILTIN_URL : '',
				apiType: asApiType(group?.['apiType']),
			}),
		};
	}

	if (request.mode.kind === 'add-model') {
		const group = findVendorGroup(groups, request.mode.groupName);
		const existingKey = hasKey(group);
		return {
			request,
			groups,
			allowProviderChoice: false,
			groupNameLocked: true,
			lockIdentity: false,
			apiKeyOptional: existingKey,
			hasExistingKey: existingKey,
			draft: {
				presetId: 'custom',
				groupName: request.mode.groupName,
				apiKey: '',
				apiType: asApiType(group?.['apiType']),
				modelId: '',
				name: '',
				url: '',
				toolCalling: true,
				vision: false,
				maxInputTokens: '128000',
				maxOutputTokens: '16000',
			},
		};
	}

	const context: ITeenvaFormContext = {
		request,
		groups,
		allowProviderChoice: request.mode.kind === 'add-group' || request.mode.allowProviderChoice,
		groupNameLocked: true,
		lockIdentity: true,
		apiKeyOptional: false,
		hasExistingKey: false,
		draft: emptyDraft(),
	};
	applyTeenvaPreset(context, 'teenva');
	return context;
}

export function applyTeenvaPreset(context: ITeenvaFormContext, presetId: string): void {
	const preset = TEENVA_PROVIDER_PRESETS.find(entry => entry.id === presetId) ?? TEENVA_PROVIDER_PRESETS[0];
	const group = preset.lockIdentity
		? context.groups.find(entry => isTeenvaBuiltinProviderGroup(entry.vendor, entry.name))
		: findVendorGroup(context.groups, preset.groupName);
	context.draft.presetId = preset.id;
	context.draft.groupName = preset.groupName;
	context.draft.apiKey = '';
	context.draft.apiType = preset.apiType;
	context.draft.modelId = preset.modelId;
	context.draft.name = preset.name;
	context.draft.url = preset.url;
	context.draft.toolCalling = true;
	context.draft.vision = false;
	context.draft.maxInputTokens = '128000';
	context.draft.maxOutputTokens = '16000';
	context.lockIdentity = preset.lockIdentity;
	context.groupNameLocked = preset.lockIdentity;
	context.apiKeyOptional = preset.apiKeyOptional || hasKey(group);
	context.hasExistingKey = hasKey(group);
	context.originalModelId = preset.lockIdentity ? TEENVA_BUILTIN_MODEL_ID : undefined;
}

/** The reason Save stays disabled, when the form is not ready. */
export function validateTeenvaForm(context: ITeenvaFormContext): string | undefined {
	const draft = context.draft;
	const groupName = draft.groupName.trim();
	if (!groupName) {
		return localize('teenva.modelDialog.groupNameRequired', "Enter a group name.");
	}

	const creating = context.request.mode.kind === 'setup' || context.request.mode.kind === 'add-group';
	const builtinUpdate = context.lockIdentity && isTeenvaBuiltinProviderGroup(TEENVA_VENDOR, groupName);
	if (creating && !builtinUpdate) {
		if (isTeenvaBuiltinProviderGroup(TEENVA_VENDOR, groupName)) {
			return localize('teenva.modelDialog.reservedName', "That name is reserved for the built-in Teenva AI model.");
		}
		if (context.groups.some(group => group.vendor === TEENVA_VENDOR && group.name === groupName)) {
			return localize('teenva.modelDialog.groupExists', "A model group with this name already exists.");
		}
	}

	const modelId = context.lockIdentity ? TEENVA_BUILTIN_MODEL_ID : draft.modelId.trim();
	if (!modelId) {
		return localize('teenva.modelDialog.modelIdRequired', "Enter a model id.");
	}
	if (!draft.name.trim()) {
		return localize('teenva.modelDialog.nameRequired', "Enter a display name.");
	}
	const url = context.lockIdentity ? TEENVA_BUILTIN_URL : draft.url.trim();
	if (!/^https?:\/\//i.test(url)) {
		return localize('teenva.modelDialog.badUrl', "Enter a URL that starts with http:// or https://.");
	}

	const maxInputTokens = Number(draft.maxInputTokens);
	const maxOutputTokens = Number(draft.maxOutputTokens);
	if (!Number.isInteger(maxInputTokens) || maxInputTokens < 1) {
		return localize('teenva.modelDialog.badInputTokens', "Enter a maximum input token count.");
	}
	if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) {
		return localize('teenva.modelDialog.badOutputTokens', "Enter a maximum output token count.");
	}

	const group = findVendorGroup(context.groups, groupName);
	if (groupModels(group).some(model => model.id === modelId && model.id !== context.originalModelId)) {
		return localize('teenva.modelDialog.duplicateModel', "This group already has a model with that id.");
	}
	if (!context.apiKeyOptional && !context.hasExistingKey && !draft.apiKey.trim()) {
		return localize('teenva.modelDialog.apiKeyRequired', "Enter an API key.");
	}
	return undefined;
}

export function readTeenvaModelCommit(context: ITeenvaFormContext): ITeenvaModelCommit | undefined {
	if (validateTeenvaForm(context)) {
		return undefined;
	}
	const draft = context.draft;
	const creating = context.request.mode.kind === 'setup' || context.request.mode.kind === 'add-group';
	const intent: ITeenvaModelCommit['intent'] = context.lockIdentity
		? 'builtin'
		: context.request.mode.kind === 'edit-model'
			? 'edit-model'
			: context.request.mode.kind === 'add-model'
				? 'add-model'
				: 'create-group';
	const modelId = context.lockIdentity ? TEENVA_BUILTIN_MODEL_ID : draft.modelId.trim();
	const url = context.lockIdentity ? TEENVA_BUILTIN_URL : draft.url.trim();
	return {
		presetId: draft.presetId,
		intent: creating && context.lockIdentity ? 'builtin' : intent,
		groupName: context.lockIdentity ? TEENVA_BUILTIN_GROUP_NAME : draft.groupName.trim(),
		originalModelId: context.originalModelId,
		apiKey: draft.apiKey.trim(),
		apiType: draft.apiType,
		model: {
			id: modelId,
			name: draft.name.trim(),
			url,
			apiType: draft.apiType,
			toolCalling: draft.toolCalling,
			vision: draft.vision,
			maxInputTokens: Number(draft.maxInputTokens),
			maxOutputTokens: Number(draft.maxOutputTokens),
		},
	};
}

export async function ensureTeenvaBuiltinModel(languageModelsService: ILanguageModelsService, languageModelsConfigurationService: ILanguageModelsConfigurationService, limits?: ITeenvaModelLimits): Promise<void> {
	const existing = languageModelsConfigurationService.getLanguageModelsProviderGroups()
		.find(group => isTeenvaBuiltinProviderGroup(group.vendor, group.name));
	if (!existing) {
		await languageModelsService.addLanguageModelsProviderGroup(TEENVA_BUILTIN_GROUP_NAME, TEENVA_VENDOR, teenvaBuiltinConfiguration(limits));
		return;
	}
	if (!teenvaBuiltinGroupIsIntact(existing)) {
		await languageModelsConfigurationService.updateLanguageModelsProviderGroup(existing, restoreTeenvaBuiltinGroup(existing, limits));
		return;
	}
	await ensureBuiltinVision(languageModelsConfigurationService, existing);
	if (limits) {
		await ensureBuiltinLimits(languageModelsConfigurationService, existing, limits);
	}
}

/** Keeps the built-in model's input and output caps equal to what the server runs (or the user's window setting). */
async function ensureBuiltinLimits(languageModelsConfigurationService: ILanguageModelsConfigurationService, group: ILanguageModelsProviderGroup, limits: ITeenvaModelLimits): Promise<void> {
	const models = Array.isArray(group['models']) ? group['models'] : [];
	let changed = false;
	const next = models.map(model => {
		if (!model || typeof model !== 'object' || (model as { id?: unknown }).id !== TEENVA_BUILTIN_MODEL_ID) {
			return model;
		}
		const entry = model as { maxInputTokens?: unknown; maxOutputTokens?: unknown };
		if (entry.maxInputTokens === limits.maxInputTokens && entry.maxOutputTokens === limits.maxOutputTokens) {
			return model;
		}
		changed = true;
		return { ...model, maxInputTokens: limits.maxInputTokens, maxOutputTokens: limits.maxOutputTokens };
	});
	if (changed) {
		await languageModelsConfigurationService.updateLanguageModelsProviderGroup(group, { ...group, models: next });
	}
}

async function ensureBuiltinVision(languageModelsConfigurationService: ILanguageModelsConfigurationService, group: ILanguageModelsProviderGroup): Promise<void> {
	const models = Array.isArray(group['models']) ? group['models'] : [];
	let changed = false;
	const next = models.map(model => {
		if (!model || typeof model !== 'object' || (model as { id?: unknown }).id !== TEENVA_BUILTIN_MODEL_ID) {
			return model;
		}
		if ((model as { vision?: unknown }).vision === true) {
			return model;
		}
		changed = true;
		return { ...model, vision: true };
	});
	if (changed) {
		await languageModelsConfigurationService.updateLanguageModelsProviderGroup(group, { ...group, models: next });
	}
}

export async function commitTeenvaModelForm(services: ITeenvaModelFormServices, commit: ITeenvaModelCommit): Promise<void> {
	await services.extensionService.activateByEvent('onStartupFinished');
	await services.extensionService.activateByEvent(`onLanguageModelChatProvider:${TEENVA_VENDOR}`);
	await services.languageModelsConfigurationService.whenReady;

	if (commit.intent === 'builtin') {
		await ensureTeenvaBuiltinModel(services.languageModelsService, services.languageModelsConfigurationService);
		await updateModelInGroup(services, TEENVA_BUILTIN_GROUP_NAME, commit, TEENVA_BUILTIN_MODEL_ID);
		if (commit.apiKey) {
			await services.languageModelsService.updateLanguageModelsProviderGroupApiKey(TEENVA_VENDOR, TEENVA_BUILTIN_GROUP_NAME, commit.apiKey);
		}
	} else if (commit.intent === 'create-group') {
		const configuration: IStringDictionary<unknown> = {
			apiType: commit.apiType,
			models: [commit.model],
		};
		if (commit.apiKey) {
			configuration.apiKey = commit.apiKey;
		}
		await services.languageModelsService.addLanguageModelsProviderGroup(commit.groupName, TEENVA_VENDOR, configuration);
	} else {
		await updateModelInGroup(services, commit.groupName, commit, commit.originalModelId);
		if (commit.apiKey) {
			await services.languageModelsService.updateLanguageModelsProviderGroupApiKey(TEENVA_VENDOR, commit.groupName, commit.apiKey);
		}
	}

	if (KNOWN_PROVIDER_SETTINGS.has(commit.presetId)) {
		await services.configurationService.updateValue('teenva.ai.provider', commit.presetId, ConfigurationTarget.USER);
	}
	await services.configurationService.updateValue('teenva.ai.baseUrl', commit.model.url, ConfigurationTarget.USER);
	await services.configurationService.updateValue('teenva.ai.modelId', commit.model.id, ConfigurationTarget.USER);
	services.chatEntitlementService.markSetupCompleted();
}

function restoreTeenvaBuiltinGroup(group: ILanguageModelsProviderGroup, limits?: ITeenvaModelLimits): ILanguageModelsProviderGroup {
	const models = Array.isArray(group['models']) ? group['models'] : [];
	const others = models.filter(model => !model || typeof model !== 'object' || (model as { id?: unknown }).id !== TEENVA_BUILTIN_MODEL_ID);
	const builtinModels = teenvaBuiltinConfiguration(limits).models;
	return {
		...group,
		apiType: 'chat-completions',
		models: [...(Array.isArray(builtinModels) ? builtinModels : []), ...others],
	};
}

async function updateModelInGroup(services: ITeenvaModelFormServices, groupName: string, commit: ITeenvaModelCommit, originalModelId: string | undefined): Promise<void> {
	const group = findVendorGroup(services.languageModelsConfigurationService.getLanguageModelsProviderGroups(), groupName);
	if (!group) {
		throw new Error(`Language model provider group ${groupName} not found.`);
	}
	const models = Array.isArray(group['models']) ? [...group['models']] : [];
	const index = originalModelId === undefined ? -1 : models.findIndex(model => asRecord(model)?.id === originalModelId);
	const existing = index >= 0 ? asRecord(models[index]) : undefined;
	const next = { ...(existing ?? {}), ...commit.model };
	if (index >= 0) {
		models[index] = next;
	} else {
		models.push(next);
	}
	await services.languageModelsConfigurationService.updateLanguageModelsProviderGroup(group, {
		...group,
		apiType: commit.apiType,
		models,
	});
}

function emptyDraft(): ITeenvaModelDraft {
	return {
		presetId: 'teenva',
		groupName: '',
		apiKey: '',
		apiType: 'chat-completions',
		modelId: '',
		name: '',
		url: '',
		toolCalling: true,
		vision: false,
		maxInputTokens: '128000',
		maxOutputTokens: '16000',
	};
}

function draftFromModel(presetId: string, groupName: string, model: Record<string, unknown> | undefined, fallback: { id: string; name: string; url: string; apiType: TeenvaApiType }): ITeenvaModelDraft {
	return {
		presetId,
		groupName,
		apiKey: '',
		apiType: asApiType(model?.apiType ?? fallback.apiType),
		modelId: typeof model?.id === 'string' ? model.id : fallback.id,
		name: typeof model?.name === 'string' ? model.name : fallback.name,
		url: typeof model?.url === 'string' ? model.url : fallback.url,
		toolCalling: typeof model?.toolCalling === 'boolean' ? model.toolCalling : true,
		vision: typeof model?.vision === 'boolean' ? model.vision : false,
		maxInputTokens: typeof model?.maxInputTokens === 'number' ? String(model.maxInputTokens) : '128000',
		maxOutputTokens: typeof model?.maxOutputTokens === 'number' ? String(model.maxOutputTokens) : '16000',
	};
}

function findVendorGroup(groups: readonly ILanguageModelsProviderGroup[], name: string): ILanguageModelsProviderGroup | undefined {
	return groups.find(group => group.vendor === TEENVA_VENDOR && group.name === name);
}

function groupModels(group: ILanguageModelsProviderGroup | undefined): Record<string, unknown>[] {
	const models = group?.['models'];
	if (!Array.isArray(models)) {
		return [];
	}
	const records: Record<string, unknown>[] = [];
	for (const model of models) {
		const record = asRecord(model);
		if (record) {
			records.push(record);
		}
	}
	return records;
}

function hasKey(group: ILanguageModelsProviderGroup | undefined): boolean {
	return typeof group?.apiKey === 'string' && group.apiKey.length > 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	return value as Record<string, unknown>;
}

function asApiType(value: unknown): TeenvaApiType {
	if (value === 'responses' || value === 'messages' || value === 'chat-completions') {
		return value;
	}
	return 'chat-completions';
}
