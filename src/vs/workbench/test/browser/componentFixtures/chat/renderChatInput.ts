/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { ActionWidgetService, IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ResolveSessionConfigResult } from '../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextMenuService } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IChatWidget } from '../../../../contrib/chat/browser/chat.js';
import { OpenAgentHostAutoApprovePickerAction, OpenAgentHostModePickerAction } from '../../../../contrib/chat/browser/agentSessions/agentHost/agentHostChatInputPicker.contribution.js';
import { SessionType } from '../../../../contrib/chat/common/chatSessionsService.js';
import { getNewChatSessionResource } from '../../../../contrib/chat/common/model/chatUri.js';
import { ChatInputPart, IChatInputPartOptions, IChatInputStyles } from '../../../../contrib/chat/browser/widget/input/chatInputPart.js';
import { IChatModel } from '../../../../contrib/chat/common/model/chatModel.js';
import { IChatViewModel } from '../../../../contrib/chat/common/model/chatViewModel.js';
import { IArtifactSourceGroup } from '../../../../contrib/chat/common/tools/chatArtifactsService.js';
import { IChatInputNotification } from '../../../../contrib/chat/browser/widget/input/chatInputNotificationService.js';
import { IChatEditingSession } from '../../../../contrib/chat/common/editing/chatEditingService.js';
import { IChatSessionReviewPreferencesService } from '../../../../contrib/chat/common/editing/chatSessionReviewPreferences.js';
import { IChatTodo } from '../../../../contrib/chat/common/tools/chatTodoListService.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService } from '../../../../contrib/chat/common/languageModels.js';
import { NullLanguageModelsService } from '../../../../contrib/chat/test/common/languageModels.js';
import { ChatAgentLocation, ChatConfiguration } from '../../../../contrib/chat/common/constants.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import { ComponentFixtureContext, createEditorServices, ServiceRegistration } from '../fixtureUtils.js';
import { FixtureMenuService, registerChatFixtureServices } from './chatFixtureUtils.js';
import { ChatSpeechToTextState, IChatSpeechToTextService } from '../../../../contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { PlaceholderTextContribution } from '../../../../../editor/contrib/placeholderText/browser/placeholderTextContribution.js';
import '../../../../../editor/contrib/placeholderText/browser/placeholderText.css';

/**
 * A standalone dictation control rendered in the execute toolbar, in one of the
 * states its styling varies across. Each state changes some part of the border /
 * color / glow cascade in chat.css, so they are covered individually.
 */
export type VoiceControlState =
	| 'dictationIdle'
	| 'dictationRecording'
	| 'dictationPreparing';

interface IVoiceControlRendering {
	readonly icon: ThemeIcon;
	/** Applied to the toolbar `.action-item`, mirroring `setupDictationMicGlow`. */
	readonly itemClasses?: readonly string[];
}

const voiceControlRenderings: Record<VoiceControlState, IVoiceControlRendering> = {
	dictationIdle: { icon: Codicon.mic },
	dictationRecording: { icon: Codicon.micFilled, itemClasses: ['dictation-mic-active'] },
	dictationPreparing: { icon: Codicon.micDownloadCompact },
};

function createFixtureChatViewModel(sessionResource: URI): IChatViewModel {
	const model = new class extends mock<IChatModel>() {
		override readonly sessionResource = sessionResource;
		override readonly lastRequestObs = constObservable(undefined);
		override getRequests() { return []; }
	}();
	return new class extends mock<IChatViewModel>() {
		override readonly sessionResource = sessionResource;
		override readonly model = model;
	}();
}

export interface ChatInputFixtureOptions {
	/** Binds the input to an existing session, including session-scoped notifications. */
	readonly sessionResource?: URI;
	/** Overrides services for input-specific fixture scenarios. */
	readonly additionalServices?: (registration: ServiceRegistration) => void;
	/** Whether the fixture's Send action is enabled. The draft stays editable. */
	readonly sendEnabled?: boolean;
	readonly artifacts?: readonly { label: string; uri: string; type: 'devServer' | 'screenshot' | 'plan' | undefined }[];
	readonly editingSession?: IChatEditingSession;
	readonly sessionWorkingSet?: boolean;
	readonly sessionWorkingSetReviewEnabled?: boolean;
	readonly focusInput?: boolean;
	readonly todos?: IChatTodo[];
	/** Enables the agent sandbox setting so the permission picker renders its sandboxed state. */
	readonly sandboxingEnabled?: boolean;
	/**
	 * Renders the input the way the Agents (sessions) window does: the
	 * `.interactive-input-part` is wrapped in the sessions DOM ancestry and the
	 * `isSessionsWindow` layout path is exercised. The caller is responsible for
	 * loading the sessions stylesheet so the 32px horizontal padding applies.
	 */
	readonly isSessionsWindow?: boolean;
	/** Seeds the input editor with this text. */
	readonly value?: string;
	/** Selects this range after seeding the text, to exercise selection rendering (e.g. reverse-rounded corners). */
	readonly selection?: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
	/** Sets the fixture width, useful for exercising the compact picker layout. */
	readonly width?: number;
	/** Applies additional widths after initial layout to exercise responsive restoration. */
	readonly resizeWidths?: readonly number[];
	/** Supplies models so the picker renders provider icons. */
	readonly models?: readonly ILanguageModelChatMetadataAndIdentifier[];
	/** Renders the production Copilot Agent Host mode and permissions pickers. */
	readonly agentHostSessionConfig?: ResolveSessionConfigResult;
	readonly placeholder?: string;
	/** Combines the Agent Host mode and permissions controls in the composer. */
	readonly combinedModePermissionsPicker?: boolean;
	/** Renders a standalone dictation control in the given state. */
	readonly voiceControl?: VoiceControlState;
	/** Gives the dictation control keyboard focus. */
	readonly focusVoiceControl?: boolean;
	/**
	 * Docks a notification above the input. Drives the real notification service,
	 * so the seam between the notice and the input is produced by the stack
	 * rather than staged.
	 */
	readonly notification?: IChatInputNotification;
	/** Overrides the secondary picker labels for visual states such as Plan / Allow All. */
	readonly secondaryPickerLabels?: readonly [target: string, permission: string];
}

export async function renderChatInput(context: ComponentFixtureContext, fixtureOptions: ChatInputFixtureOptions = {}): Promise<void> {
	const { container, disposableStore } = context;
	const { artifacts = [], editingSession, todos = [], isSessionsWindow = false, value, selection, sandboxingEnabled = false, width = 500, resizeWidths = [], models = [], agentHostSessionConfig, combinedModePermissionsPicker = false, voiceControl, focusVoiceControl = false, notification, secondaryPickerLabels = ['Local', 'Default permissions'] } = fixtureOptions;
	const artifactGroups: IArtifactSourceGroup[] = artifacts.length > 0 ? [{ source: { kind: 'agent' as const }, artifacts }] : [];
	const artifactsObs = observableValue<readonly IArtifactSourceGroup[]>('artifactGroups', artifactGroups);
	const sessionResource = fixtureOptions.sessionResource ?? (agentHostSessionConfig ? getNewChatSessionResource(SessionType.AgentHostCopilot) : undefined);

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: context.theme,
		fileIconTheme: context.fileIconTheme,
		additionalServices: (reg) => {
			registerChatFixtureServices(reg, { artifactGroups: artifactsObs, todos, notification, agentHostSessionConfig });
			reg.define(IActionWidgetService, ActionWidgetService);
			reg.define(IContextViewService, ContextViewService);
			reg.define(IContextMenuService, ContextMenuService);
			reg.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer() { return container; }
			}());
			if (voiceControl) {
				reg.defineInstance(IChatSpeechToTextService, new class extends mock<IChatSpeechToTextService>() {
					override readonly onDidChangeState = Event.None;
					override readonly onDidChangePreparingModel = Event.None;
					override readonly onDidChangeDownloadingModel = Event.None;
					override readonly state = ChatSpeechToTextState.Idle;
					override readonly isConfigured = true;
					override readonly isPreparingModel = false;
					override readonly isDownloadingModel = false;
				}());
			}
			if (models.length > 0) {
				const modelsById = new Map(models.map(model => [model.identifier, model]));
				reg.defineInstance(ILanguageModelsService, new class extends NullLanguageModelsService {
					override getLanguageModelIds() { return [...modelsById.keys()]; }
					override getLanguageModels() { return [...models]; }
					override getVendors() {
						return [...new Set(models.map(model => model.metadata.vendor))].map(vendor => ({
							vendor,
							displayName: vendor,
							isDefault: false,
							configuration: undefined,
							managementCommand: undefined,
							when: undefined,
						}));
					}
					override lookupLanguageModel(modelId: string) { return modelsById.get(modelId)?.metadata; }
					override hasResolvedVendor() { return true; }
				}());
			}
			fixtureOptions.additionalServices?.(reg);
		},
	});

	if (fixtureOptions.sessionWorkingSet) {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(ChatConfiguration.EditorWorkingSetEnabled, true);
		configService.updateValue = async (key: string, value: unknown) => {
			await configService.setUserConfiguration(key, value);
			configService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: setting => setting === key,
			});
		};
		instantiationService.get(IChatSessionReviewPreferencesService).setKeepUndoEnabled(fixtureOptions.sessionWorkingSetReviewEnabled ?? true);
	}

	if (artifacts.length > 0) {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(ChatConfiguration.ArtifactsEnabled, true);
	}

	if (sandboxingEnabled) {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.On);
	}

	if (combinedModePermissionsPicker) {
		const configService = instantiationService.get(IConfigurationService) as TestConfigurationService;
		await configService.setUserConfiguration(ChatConfiguration.ExperimentalModePermissionsPicker, true);
	}

	container.style.width = `${width}px`;
	container.style.backgroundColor = 'var(--vscode-sideBar-background, var(--vscode-editor-background))';
	container.classList.add('monaco-workbench');

	const session = document.createElement('div');
	session.classList.add('interactive-session');
	container.appendChild(session);

	const menuService = instantiationService.get(IMenuService) as FixtureMenuService;
	menuService.addItem(MenuId.ChatInput, { command: { id: 'workbench.action.chat.attachContext', title: '+', icon: Codicon.addCompact }, group: 'navigation', order: -1 });
	menuService.addItem(MenuId.ChatInput, { command: { id: 'workbench.action.chat.openModePicker', title: 'Agent' }, group: 'navigation', order: 1 });
	menuService.addItem(MenuId.ChatInput, { command: { id: 'workbench.action.chat.openModelPicker', title: 'GPT-5.3-Codex' }, group: 'navigation', order: 3 });
	menuService.addItem(MenuId.ChatInput, { command: { id: 'workbench.action.chat.configureTools', title: '', icon: Codicon.settingsCompact }, group: 'navigation', order: 100 });
	if (voiceControl) {
		// Order 2 puts the dictation control between the pickers and Send.
		menuService.addItem(MenuId.ChatExecute, { command: { id: 'fixture.voiceControl', title: 'Dictate', icon: voiceControlRenderings[voiceControl].icon }, group: 'navigation', order: 2 });
	}
	menuService.addItem(MenuId.ChatExecute, { command: { id: 'workbench.action.chat.submit', title: 'Send', icon: Codicon.arrowUpCompact, precondition: fixtureOptions.sendEnabled === false ? ContextKeyExpr.false() : undefined }, group: 'navigation', order: 4 });
	const hasCustomSecondaryPickerLabels = fixtureOptions.secondaryPickerLabels !== undefined;
	menuService.addItem(MenuId.ChatInputSecondary, { command: { id: hasCustomSecondaryPickerLabels ? 'fixture.secondaryTarget' : 'workbench.action.chat.openSessionTargetPicker', title: secondaryPickerLabels[0] }, group: 'navigation', order: 0 });
	if (hasCustomSecondaryPickerLabels) {
		menuService.addItem(MenuId.ChatInputSecondary, { command: { id: 'fixture.secondaryPermission', title: secondaryPickerLabels[1] }, group: 'navigation', order: 10 });
	} else if (agentHostSessionConfig) {
		menuService.addItem(MenuId.ChatInputSecondary, { command: { id: OpenAgentHostModePickerAction.ID, title: 'Agent Mode' }, group: 'navigation', order: 0.7 });
		menuService.addItem(MenuId.ChatInputSecondary, { command: { id: OpenAgentHostAutoApprovePickerAction.ID, title: 'Auto-Approve' }, group: 'navigation', order: 0.8 });
	} else {
		menuService.addItem(MenuId.ChatInputSecondary, { command: { id: 'workbench.action.chat.openPermissionPicker', title: 'Default Permissions' }, group: 'navigation', order: 10 });
	}

	const options: IChatInputPartOptions = {
		renderFollowups: false,
		renderInputToolbarBelowInput: false,
		renderWorkingSet: !!editingSession,
		menus: { executeToolbar: MenuId.ChatExecute, telemetrySource: 'fixture' },
		widgetViewKindTag: 'view',
		inputEditorMinLines: 2,
		isSessionsWindow,
		// The sandbox toggle is specific to the local harness, so present the
		// input as the local session type when exercising the sandboxed state.
		sessionTypePickerDelegate: agentHostSessionConfig
			? { getActiveSessionProvider: () => SessionType.AgentHostCopilot }
			: sandboxingEnabled
				? { getActiveSessionProvider: () => SessionType.Local }
				: undefined,
	};
	const styles: IChatInputStyles = {
		overlayBackground: 'var(--vscode-editor-background)',
		listForeground: 'var(--vscode-foreground)',
		listBackground: 'var(--vscode-editor-background)',
	};

	const inputPart = disposableStore.add(instantiationService.createInstance(ChatInputPart, ChatAgentLocation.Chat, options, styles, false));
	const mockWidget = new class extends mock<IChatWidget>() {
		override readonly onDidChangeViewModel = new Emitter<never>().event;
		override readonly viewModel = sessionResource ? Object.assign(createFixtureChatViewModel(sessionResource), { inputPlaceholder: fixtureOptions.placeholder }) : undefined;
		override readonly contribs = [];
		override readonly location = ChatAgentLocation.Chat;
		override readonly viewContext = {};
	}();

	inputPart.render(session, '', mockWidget);
	if (fixtureOptions.placeholder) {
		// Keep the placeholder renderer local: registering it globally changes unrelated editor fixtures.
		if (!PlaceholderTextContribution.get(inputPart.inputEditor)) {
			container.style.setProperty('--vscode-editor-placeholder-foreground', 'var(--vscode-editorGhostText-foreground)');
			disposableStore.add(new PlaceholderTextContribution(inputPart.inputEditor));
		}
		inputPart.inputEditor.updateOptions({ placeholder: fixtureOptions.placeholder });
	}

	inputPart.layout(width);
	await new Promise(r => setTimeout(r, 100));
	inputPart.layout(width);
	if (resizeWidths.length > 0) {
		await Promise.all(resizeWidths.map((resizeWidth, index) => new Promise<void>(resolve => setTimeout(() => {
			container.style.width = `${resizeWidth}px`;
			inputPart.layout(resizeWidth);
			resolve();
		}, index * 16))));
	}

	if (value !== undefined) {
		inputPart.setValue(value, true);
		inputPart.layout(width);
		if (selection) {
			inputPart.inputEditor.setSelection(selection);
		}
	}
	inputPart.renderArtifactsWidget(URI.parse('chat-session:test-session'));
	await inputPart.renderChatTodoListWidget(URI.parse('chat-session:test-session'));
	await new Promise(r => setTimeout(r, 50));

	if (editingSession) {
		if (fixtureOptions.sessionWorkingSet) {
			disposableStore.add(inputPart.registerSessionFileChanges(editingSession.getDiffsForFilesInSession(), constObservable({
				enabled: constObservable(true),
				undo: async diffs => {
					await editingSession.reject(...diffs.map(diff => diff.modifiedURI));
					return true;
				},
			})));
		}
		inputPart.renderChatEditingSessionState(editingSession);
		await new Promise(r => setTimeout(r, 50));
		inputPart.layout(width);
	}

	if (voiceControl) {
		// Apply the state classes the mic-glow helper sets at runtime. They are
		// the contract between those components and the border / color / glow
		// rules in chat.css, so driving them here is what lets a screenshot lock
		// that cascade without standing up the whole speech service stack.
		const { itemClasses } = voiceControlRenderings[voiceControl];
		if (itemClasses?.length) {
			const item = session.querySelector('.chat-execute-toolbar .monaco-action-bar .action-item');
			item?.classList.add(...itemClasses);
			// The glow's intensity is audio-reactive at runtime; pin it so the
			// screenshot is deterministic.
			(item as HTMLElement | null)?.style.setProperty('--dictation-mic-level', '0.6');
		}
	}

	if (focusVoiceControl) {
		const focusTarget = session.querySelector<HTMLElement>('.chat-execute-toolbar .action-item:not(.chat-submit-button) > .action-label');
		if (!focusTarget) {
			throw new Error('Expected a visible dictation control to focus.');
		}
		context.focus(focusTarget);
	}

	if (fixtureOptions.focusInput) {
		const input = inputPart.inputEditor.getDomNode()?.querySelector<HTMLElement>('.native-edit-context, textarea.inputarea');
		if (!input) {
			throw new Error('Chat input fixture: no input to focus.');
		}
		context.focus(input);
	}
}
