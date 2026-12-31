/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import * as dom from '../../../../../../../../base/browser/dom.js';
import { ContextView, ContextViewDOMPosition } from '../../../../../../../../base/browser/ui/contextview/contextview.js';
import { DeferredPromise, timeout } from '../../../../../../../../base/common/async.js';
import { IStringDictionary } from '../../../../../../../../base/common/collections.js';
import { Codicon } from '../../../../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../../../../base/common/keyCodes.js';
import { decodeKeybinding } from '../../../../../../../../base/common/keybindings.js';
import { OS } from '../../../../../../../../base/common/platform.js';
import { Emitter, Event } from '../../../../../../../../base/common/event.js';
import { AnchorPosition } from '../../../../../../../../base/common/layout.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../../../../base/common/errors.js';
import { MutableDisposable, toDisposable } from '../../../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../../base/common/themables.js';
import { URI } from '../../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../../base/test/common/utils.js';
import { IAccessibilityService } from '../../../../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { TabbedActionListWidget } from '../../../../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewDelegate, IContextViewService } from '../../../../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IHoverService } from '../../../../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../../../../platform/label/common/label.js';
import { NullHoverService } from '../../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILayoutService } from '../../../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../../../../platform/opener/test/common/nullOpenerService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../../../platform/storage/common/storage.js';
import { StateType } from '../../../../../../../../platform/update/common/update.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../../../../services/editor/common/editorService.js';
import { IResourceEditorInput } from '../../../../../../../../platform/editor/common/editor.js';
import { ITabbedModelPickerContext, TabbedModelPicker } from '../../../../../browser/widget/input/modelPicker/modelPickerTabbedWidget.js';
import { IModelPickerOrganizationSupport } from '../../../../../browser/widget/input/modelPicker/modelPickerItemPrimitives.js';
import { ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier, ILanguageModelProviderDescriptor, ILanguageModelsService, IModelConfigurationAccess, IModelControlEntry, IModelsControlManifest } from '../../../../../common/languageModels.js';
import { ChatConfiguration } from '../../../../../common/constants.js';
import { COPILOT_MODEL_DEFAULT_MODE_KEY, COPILOT_TOP_LEVEL_MODEL_KEY, IManagedSettingsService, ManagedSettingsData } from '../../../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IModelPickerComparison, IModelPickerComparisonState, ModelComparisonAvailableContext, ModelComparisonPickerFocusedContext } from '../../../../../browser/widget/input/modelPicker/modelPickerComparison.js';
import { markOnboardingTarget } from '../../../../../../onboarding/browser/spotlight/onboardingTarget.js';
import { SpotlightPresentation } from '../../../../../../onboarding/browser/spotlight/spotlightPresentation.js';
import { ISpotlightPayload, SPOTLIGHT_PRESENTATION_KIND } from '../../../../../../onboarding/browser/spotlight/spotlightTypes.js';
import { IOnboardingScenario, OnboardingOutcome } from '../../../../../../onboarding/common/onboardingScenario.js';
import { TestHostService, TestLayoutService, TestQuickInputService } from '../../../../../../../test/browser/workbenchTestServices.js';
import '../../../../../browser/widget/input/modelPicker/media/modelPicker.css';
import { NullTelemetryService } from '../../../../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestDialogService } from '../../../../../../../../platform/dialogs/test/common/testDialogService.js';

function model(id: string, configurable = true): ILanguageModelChatMetadataAndIdentifier {
	return {
		identifier: `copilot/${id}`,
		metadata: upcastPartial<ILanguageModelChatMetadata>({
			id, name: id, family: id, vendor: 'copilot', version: '1',
			maxContextWindowTokens: 200000,
			tooltip: 'Model information.',
			configurationSchema: configurable ? {
				properties: {
					effort: { type: 'string', group: 'navigation', enum: ['low', 'high'], enumItemLabels: ['Low', 'High'], default: 'low' },
					context: { type: 'number', group: 'tokens', enum: [32000, 64000], default: 32000 },
				}
			} : undefined,
		}),
	};
}

function harnessModel(harness: 'claude' | 'codex', id: string): ILanguageModelChatMetadataAndIdentifier {
	const result = model(id);
	return {
		...result,
		identifier: `agent-host-${harness}/${id}`,
		metadata: {
			...result.metadata,
			vendor: `agent-host-${harness}`,
			modelGroup: { id: harness },
			targetChatSessionType: `agent-host-${harness}`,
		},
	};
}

function createAutoModel(): ILanguageModelChatMetadataAndIdentifier {
	const auto = model('auto');
	return {
		...auto,
		metadata: {
			...auto.metadata,
			name: 'Auto',
			detail: '10% discount',
			autoModelDiscountPercent: 10,
			tooltip: ILanguageModelChatMetadata.getAutoModelDescription(),
			configurationSchema: {
				properties: {
					tier: {
						type: 'string', group: 'navigation', title: 'Optimize for',
						enum: ['efficiency', 'balance', 'intelligence'],
						enumItemLabels: ['Efficiency', 'Balance', 'Intelligence'],
						enumDescriptions: ['Cheaper models', 'Balances capability and cost', 'Most capable models'],
						default: 'balance',
					},
				}
			},
		},
	};
}

suite('TabbedModelPicker', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const models = [model('First'), model('Second'), model('Fixed', false)];

	function createPicker(options: {
		agentModelPreferences?: ITabbedModelPickerContext['agentModelPreferences'];
		models?: ILanguageModelChatMetadataAndIdentifier[];
		access?: IModelConfigurationAccess;
		details?: string;
		cacheWarm?: boolean;
		contextViewLayer?: number;
		inDialog?: boolean;
		/** Vertical placement of the anchor, which otherwise sits at the bottom of the window like the chat input. */
		anchorTop?: string;
		realContextView?: boolean;
		policyDefault?: string;
		userDefault?: string;
		managedSettings?: ManagedSettingsData;
		selectedModelId?: string;
		pinnedModelIds?: string[];
		controlModels?: IStringDictionary<IModelControlEntry>;
		controlManifest?: IModelsControlManifest;
		entitlement?: ChatEntitlement;
		showUnavailable?: boolean;
		organizationSupport?: IModelPickerOrganizationSupport;
		manageSettingsUrl?: string;
		showManageModels?: boolean;
		manageModelsDisabledReason?: string;
		comparisonKeybinding?: number;
		providerPlaceholders?: ITabbedModelPickerContext['providerPlaceholders'];
		beforeSave?: (values: IStringDictionary<unknown>) => Promise<void>;
		comparison?: IModelPickerComparison;
		comparisonModels?: ILanguageModelChatMetadataAndIdentifier[];
	} = {}) {
		const container = dom.append(document.body, dom.$('.monaco-workbench.monaco-reduce-motion'));
		container.style.cssText = '--vscode-spacing-size60: 6px; --vscode-spacing-size160: 16px; --vscode-spacing-size200: 20px; --vscode-spacing-size280: 28px;';
		disposables.add(toDisposable(() => container.remove()));
		const anchorContainer = options.inDialog ? dom.append(container, dom.$('.monaco-dialog-box')) : container;
		const anchor = dom.append(anchorContainer, dom.$('button'));
		anchor.style.cssText = `position: fixed; ${options.anchorTop !== undefined ? `top: ${options.anchorTop}` : 'bottom: 20px'}; left: 20px; width: 120px; height: 22px;`;
		let popup = dom.append(container, dom.$('div'));
		const render = disposables.add(new MutableDisposable());
		let activeDelegate: IContextViewDelegate | undefined;
		let contextView = upcastPartial<IContextViewService>({
			showContextView: delegate => {
				activeDelegate = delegate;
				render.value = delegate.render(popup) ?? undefined;
				return { close: () => contextView.hideContextView() };
			},
			hideContextView: () => {
				const delegate = activeDelegate;
				activeDelegate = undefined;
				delegate?.onHide?.();
				render.clear();
				dom.clearNode(popup);
			},
			getContextViewElement: () => popup,
			layout: () => { },
		});
		if (options.realContextView) {
			container.style.height = '100vh';
			const view = disposables.add(new ContextView(container, ContextViewDOMPosition.ABSOLUTE));
			popup = view.getViewElement();
			contextView = upcastPartial<IContextViewService>({
				showContextView: delegate => {
					activeDelegate = delegate;
					view.show(delegate);
					return { close: () => view.hide() };
				},
				hideContextView: () => view.hide(),
				getContextViewElement: () => popup,
				layout: () => view.layout(),
			});
		}
		const instantiationService = disposables.add(new TestInstantiationService());
		const configurationService = new class extends TestConfigurationService {
			managed = options.policyDefault !== undefined;

			override inspect<T>(key: string): IConfigurationValue<T> {
				const result = super.inspect<T>(key);
				return this.managed && key === ChatConfiguration.DefaultModel ? { ...result, policyValue: result.value } : result;
			}
		}({ [ChatConfiguration.DefaultModel]: options.policyDefault ?? options.userDefault });
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		instantiationService.set(IConfigurationService, configurationService);
		instantiationService.set(IContextViewService, contextView);
		instantiationService.set(IHoverService, NullHoverService);
		instantiationService.set(IOpenerService, NullOpenerService);
		instantiationService.set(ILabelService, upcastPartial<ILabelService>({ getUriLabel: resource => resource.path }));
		const openedEditors: IResourceEditorInput[] = [];
		instantiationService.stub(IEditorService, {}, 'openEditor', async (input: IResourceEditorInput) => {
			openedEditors.push(input);
			return undefined;
		});
		const keybindingService = new MockKeybindingService();
		if (options.comparisonKeybinding) {
			const binding = decodeKeybinding(options.comparisonKeybinding, OS)!;
			sinon.stub(keybindingService, 'lookupKeybinding').returns(keybindingService.resolveKeybinding(binding)[0]);
		}
		instantiationService.set(IKeybindingService, keybindingService);
		const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		instantiationService.set(IContextKeyService, contextKeyService);
		instantiationService.set(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return true; }
		}());
		instantiationService.set(ILayoutService, upcastPartial<ILayoutService>({
			getContainer: () => container, mainContainer: container, onDidChangeActiveContainer: Event.None,
		}));
		instantiationService.set(IStorageService, disposables.add(new InMemoryStorageService()));
		let managedSettings = options.managedSettings ?? {};
		const managedSettingsChanged = disposables.add(new Emitter<void>());
		instantiationService.set(IManagedSettingsService, upcastPartial<IManagedSettingsService>({
			onDidChangeManagedSettings: managedSettingsChanged.event,
			getManagedSettings: () => managedSettings,
			getManagedSettingValue: key => managedSettings[key],
		}));
		let entitlement = options.entitlement ?? ChatEntitlement.Pro;
		const entitlementChanged = disposables.add(new Emitter<void>());
		instantiationService.set(IChatEntitlementService, upcastPartial<IChatEntitlementService>({
			get entitlement() { return entitlement; },
			onDidChangeEntitlement: entitlementChanged.event,
		}));
		instantiationService.set(ILanguageModelsService, upcastPartial<ILanguageModelsService>({
			getVendors: () => [
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'copilot', displayName: 'Copilot', isDefault: true }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'claude', displayName: 'Claude' }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'codex', displayName: 'Codex' }),
				upcastPartial<ILanguageModelProviderDescriptor>({ vendor: 'ollama', displayName: 'Ollama' }),
			],
			getLanguageModelGroups: () => [],
			getModelsControlManifest: () => options.controlManifest ?? { free: {}, paid: {} },
		}));
		const changed = disposables.add(new Emitter<readonly string[]>());
		const values = new Map<string, IStringDictionary<unknown>>();
		const access: IModelConfigurationAccess = options.access ?? {
			getModelConfiguration: id => values.get(id),
			getModelConfigurationActions: () => [],
			setModelConfiguration: async (id, next) => {
				if (options.beforeSave) {
					await options.beforeSave(next);
				}
				values.set(id, { ...values.get(id), ...next });
				changed.fire([id]);
			},
			onDidChange: changed.event,
		};
		const selections: string[] = [];
		const pins: string[] = [];
		const configurationChanges: Parameters<ITabbedModelPickerContext['onConfigurationChanged']>[] = [];
		let hintDismissed = false;
		const availableModels = options.models ?? models;
		const context: ITabbedModelPickerContext = {
			agentModelPreferences: options.agentModelPreferences,
			comparison: options.comparison,
			models: availableModels, selectedModelId: options.selectedModelId ?? availableModels[0]?.identifier,
			comparisonModels: options.comparisonModels,
			pinnedModelIds: options.pinnedModelIds ?? [],
			controlModels: options.controlModels ?? Object.fromEntries(availableModels.map(model => [model.metadata.id, { exists: true, featured: true, label: model.metadata.name }])),
			configurationAccess: access, isUBB: false, showManageModels: options.showManageModels ?? false, manageModelsDisabledReason: options.manageModelsDisabledReason, providerPlaceholders: options.providerPlaceholders ?? [],
			unavailableContext: { show: !!options.showUnavailable, currentVSCodeVersion: '1.140.0', manageSettingsUrl: options.manageSettingsUrl, organizationSupport: options.organizationSupport, updateStateType: StateType.Idle },
			onUnavailableLinkClick: () => { },
			onSelect: model => selections.push(model.identifier),
			onTogglePin: (id, pinned) => { if (pinned) { pins.push(id); } },
			onManageModels: () => { },
			onDidToggleOtherModels: () => { },
			onDidSearch: () => { },
			onConfigurationChanged: (...change) => configurationChanges.push(change),
			cacheBreakHint: undefined,
			configurationCacheBreakHint: options.cacheWarm ? { text: 'Changing options resets the prompt cache.', link: undefined, dismiss: () => { hintDismissed = true; } } : undefined,
		};
		const picker = disposables.add(instantiationService.createInstance(TabbedModelPicker));
		picker.show(anchor, context, options.details, false, options.contextViewLayer);
		return {
			picker, popup, anchor, context, selections, pins, values, changed, configurationService, configurationChanges, contextKeyService, openedEditors,
			dismiss: () => contextView.hideContextView(),
			setEntitlement: (value: ChatEntitlement) => {
				entitlement = value;
				entitlementChanged.fire();
			},
			setManagedSettings: (value: ManagedSettingsData) => {
				managedSettings = value;
				managedSettingsChanged.fire();
			},
			get hintDismissed() { return hintDismissed; },
			get contextViewLayer() { return activeDelegate?.layer; },
			get anchorPosition() { return activeDelegate?.anchorPosition; },
		};
	}

	function element(container: ParentNode, selector: string): HTMLElement {
		const element = container.querySelector<HTMLElement>(selector);
		assert.ok(element, selector);
		return element;
	}

	function openDetails(popup: HTMLElement, name: string): void {
		element(popup, `[role="button"][aria-label^="${name} Details"]`).click();
	}

	function goBack(popup: HTMLElement): void {
		element(popup, '[role="button"][aria-label^="Back to Models"]').click();
	}

	test('dialog-hosted details preserve the requested popup layer and below-anchor placement', () => {
		const result = createPicker({ inDialog: true, contextViewLayer: 1, details: models[0].identifier });
		const details = {
			layer: result.contextViewLayer,
			position: result.anchorPosition,
			model: result.popup.querySelector('.chat-model-card-name')?.textContent,
		};
		goBack(result.popup);
		assert.deepStrictEqual({
			details,
			list: { layer: result.contextViewLayer, position: result.anchorPosition },
			visible: result.picker.isVisible,
			selections: result.selections,
		}, {
			details: { layer: 1, position: AnchorPosition.BELOW, model: 'First' },
			list: { layer: 1, position: AnchorPosition.BELOW },
			visible: true,
			selections: [],
		});
	});

	for (const { placement, anchorTop, position } of [
		// Inline chat's input sits near the top of an editor, with little room above it.
		{ placement: 'near the top of the window', anchorTop: '40px', position: AnchorPosition.BELOW },
		{ placement: 'with too little room on either side', anchorTop: 'calc(50% - 11px)', position: AnchorPosition.ABOVE },
	]) {
		test(`the popup and its tabs fit beside an anchor ${placement} without covering it, on every tab`, () => {
			const local = model('Local');
			const result = createPicker({
				models: [...Array.from({ length: 40 }, (_, index) => model(`Model ${index}`)), {
					...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' },
				}],
				anchorTop,
				cacheWarm: true,
			});
			const anchorBounds = result.anchor.getBoundingClientRect();
			const placed = () => {
				const space = result.anchorPosition === AnchorPosition.ABOVE ? anchorBounds.top : result.anchor.ownerDocument.defaultView!.innerHeight - anchorBounds.bottom;
				const height = element(result.popup, '.chat-model-picker-widget').getBoundingClientRect().height;
				return { position: result.anchorPosition, fits: height <= space, height };
			};
			const initial = placed();
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			assert.deepStrictEqual({ initial, otherProvider: placed() }, {
				initial: { position, fits: true, height: initial.height },
				otherProvider: { position, fits: true, height: initial.height },
			});
		});
	}

	test('opens below at full height when only the tabs keep the popup from fitting above', () => {
		const natural = createPicker({ cacheWarm: true });
		const height = element(natural.popup, '.chat-model-picker-widget').getBoundingClientRect().height;
		const tabBarHeight = element(natural.popup, '.chat-model-picker-tabbar').getBoundingClientRect().height;
		natural.dismiss();
		// Above, there is room for the list and its banner but not for all of the tabs.
		const result = createPicker({ cacheWarm: true, anchorTop: `${height - tabBarHeight / 2}px` });
		assert.deepStrictEqual({
			position: result.anchorPosition,
			height: element(result.popup, '.chat-model-picker-widget').getBoundingClientRect().height,
		}, { position: AnchorPosition.BELOW, height });
	});

	function defaultBadgeModels(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-org-default-badge:not([hidden])'), badge => {
			const name = badge.closest('.monaco-list-row')?.querySelector('.title')?.textContent;
			assert.ok(name);
			return name;
		});
	}

	function selectedModels(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-model[aria-checked="true"] .title'), title => title.textContent!);
	}

	test('guided selection keeps the popup open, preserves configuration edits, excludes routing, and exposes accessible navigation', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			nextLabel: 'Configure Judge',
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		let finished = false;
		const comparison: IModelPickerComparison = {
			showPickerHint: constObservable(true),
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => state.set({ ...state.get()!, selectedModelIds: [id], canGoNext: state.get()!.hasNextStep !== false, canFinish: true, status: { text: '1 selected' } }, undefined),
			setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			back: () => {
				if (state.get()?.title === 'Synthesizer') {
					state.set({ ...state.get()!, title: 'Judge', backLabel: 'Configure Attempts', nextLabel: 'Configure Synthesis' }, undefined);
				} else {
					state.set(attempts, undefined);
				}
			},
			next: () => {
				const toSynthesizer = state.get()?.title === 'Judge';
				state.set({
					...attempts,
					title: toSynthesizer ? 'Synthesizer' : 'Judge',
					description: 'Optional review.',
					multiple: false,
					canGoBack: true,
					canFinish: true,
					hasNextStep: !toSynthesizer,
					backLabel: toSynthesizer ? 'Configure Judge' : 'Configure Attempts',
					nextLabel: toSynthesizer ? undefined : 'Configure Synthesis',
				}, undefined);
			},
			finish: () => finished = true,
		};
		const promotional = { ...models[0], metadata: { ...models[0].metadata, promo: { id: 'offer', discountPercent: 25, message: 'Temporary offer.' } } };
		const { popup, picker, selections, values } = createPicker({ models: [createAutoModel(), promotional, ...models.slice(1)], comparison, showManageModels: true });
		const hides: boolean[] = [];
		disposables.add(picker.onDidHide(event => hides.push(event.finishedComparison)));
		const searchAction = element(popup, '[data-id="search"]');
		assert.deepStrictEqual({
			actions: [...popup.querySelectorAll<HTMLElement>('.tabbed-action-list-tabbar > .tabbed-action-list-tabbar-action')].map(action => action.dataset.id),
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			comparison: popup.querySelector('[data-id="comparison"]')?.getAttribute('aria-pressed'),
			footer: element(popup, '.tabbed-action-list-footer .monaco-button').getAttribute('aria-label'),
			search: {
				ariaLabel: searchAction.getAttribute('aria-label'),
				htmlTitle: searchAction.getAttribute('title'),
			},
		}, {
			actions: ['comparison', 'search'],
			addProvider: true,
			comparison: 'false',
			footer: 'Send Query to Multiple Models',
			search: {
				ariaLabel: 'Search Models',
				htmlTitle: 'Search Models',
			},
		});
		element(popup, '.tabbed-action-list-footer .monaco-button').click();
		const footerButtons = () => [...popup.querySelectorAll<HTMLElement>('.model-picker-comparison-actions .monaco-button')].filter(button => button.style.display !== 'none');
		/** Each footer button's label, with `(disabled)` when it is shown but cannot be used. */
		const buttons = () => footerButtons().map(button => `${button.getAttribute('aria-label') ?? button.textContent?.trim()}${button.classList.contains('disabled') ? ' (disabled)' : ''}`);
		const button = (label: string) => {
			const match = footerButtons().find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === label);
			assert.ok(match, label);
			return match;
		};
		const footerStatus = () => popup.querySelector('.model-picker-comparison-status')?.textContent;
		// Counted from the set size, since a short popup may scroll some choices out of view.
		const offered = (role: string) => Number(popup.querySelector(`[role="${role}"]`)?.getAttribute('aria-setsize') ?? 0);
		const firstRow = element(popup, '.chat-model-picker-model');
		assert.deepStrictEqual({
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			comparisonScope: element(popup, '.action-widget').classList.contains('model-picker-comparison'),
			routing: listRows(popup).some(label => label === 'Auto'),
			checks: offered('menuitemcheckbox'),
			checkboxes: popup.querySelectorAll('.chat-model-picker-comparison-checkbox').length,
			buttons: buttons(),
			status: footerStatus(),
			badge: firstRow.querySelector('.action-item-badge')?.textContent,
			configuration: firstRow.querySelector('.action-list-item-toolbar .action-label')?.textContent,
			details: firstRow.querySelector('.action-list-item-toolbar .action-label')?.getAttribute('aria-label'),
			accessible: firstRow.getAttribute('aria-label'),
			hover: firstRow.getAttribute('title'),
		}, {
			heading: 'Select models.', addProvider: false, comparisonScope: true, routing: false, checks: 3, checkboxes: 3, buttons: ['Done (disabled)', 'Configure Judge (disabled)'], status: '',
			badge: '25% off', configuration: 'Low · 32K', details: 'First Details, Low · 32K',
			accessible: 'First, 25% off, Effort Level: Low, Context: 32K',
			hover: 'First · Low · 32K',
		});
		button('Done').click();
		assert.deepStrictEqual({ finished, visible: picker.isVisible }, { finished: false, visible: true }, 'disabled Done does nothing');
		openDetails(popup, 'First');
		element(popup, '.chat-model-card [aria-label="Effort Level"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({
			step: state.get()?.title,
			comparisonModels: state.get()?.selectedModelIds,
			configuration: values.get(promotional.identifier),
			selections,
			visible: picker.isVisible,
		}, {
			step: 'Attempts', comparisonModels: [], configuration: { effort: 'high' }, selections: [], visible: true,
		});
		goBack(popup);
		const list = element(popup, '.monaco-list');
		list.focus();
		list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		assert.deepStrictEqual({
			visible: picker.isVisible, selected: selectedModels(popup).length, selections,
			checked: popup.querySelectorAll('.chat-model-picker-comparison-checked .chat-model-picker-comparison-checkbox.checked').length,
			count: popup.querySelector('select'),
			buttons: buttons(),
			status: footerStatus(),
		}, { visible: true, selected: 1, selections: [], checked: 1, count: null, buttons: ['Done', 'Configure Judge'], status: '1 selected' });
		button('Configure Judge').click();
		assert.deepStrictEqual({
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			buttons: buttons(),
			radios: offered('menuitemradio'),
			checkboxes: popup.querySelectorAll('[role="menuitemcheckbox"], .chat-model-picker-comparison-checkbox').length,
		}, { heading: 'Optional review.', addProvider: false, buttons: ['Configure Attempts', 'Done', 'Configure Synthesis (disabled)'], radios: 3, checkboxes: 0 });
		element(popup, '.chat-model-picker-model').click();
		const judgeWithChoice = buttons();
		button('Configure Synthesis').click();
		assert.deepStrictEqual({
			judgeWithChoice,
			heading: popup.querySelector('.action-list-header-text')?.textContent,
			addProvider: !!popup.querySelector('[data-id="addProvider"]'),
			radios: offered('menuitemradio'),
			buttons: buttons(),
		}, { judgeWithChoice: ['Configure Attempts', 'Done', 'Configure Synthesis'], heading: 'Optional review.', addProvider: false, radios: 3, buttons: ['Configure Judge', 'Done'] });
		button('Configure Judge').click();
		assert.strictEqual(popup.querySelector('.action-list-header-text')?.textContent, 'Optional review.');
		button('Configure Attempts').click();
		assert.strictEqual(popup.querySelector('.action-list-header-text')?.textContent, 'Select models.');
		element(popup, '[data-id="comparison"]').click();
		assert.strictEqual(element(popup, '[data-id="addProvider"]').getAttribute('aria-label'), 'Add Models...');
		element(popup, '[data-id="comparison"]').click();
		element(popup, '.chat-model-picker-model').click();
		button('Configure Judge').click();
		button('Done').click();
		assert.deepStrictEqual({ finished, visible: picker.isVisible, selections, hides }, { finished: true, visible: false, selections: [], hides: [true] });
	});

	test('model management retains its Add Models label and plus icon', () => {
		const { popup } = createPicker({ showManageModels: true });
		const action = element(popup, '[data-id="addProvider"]');
		assert.deepStrictEqual({
			label: action.getAttribute('aria-label'),
			addIcon: !!action.querySelector('.codicon-add'),
			comparisonFooter: !!popup.querySelector('.tabbed-action-list-footer'),
		}, { label: 'Add Models...', addIcon: true, comparisonFooter: false });
	});

	test('model management is disabled with its reason when models cannot be added', () => {
		const { popup, picker } = createPicker({ showManageModels: true, manageModelsDisabledReason: 'Not supported here' });
		const action = element(popup, '[data-id="addProvider"]');
		action.click();
		assert.deepStrictEqual({
			disabled: action.getAttribute('aria-disabled'),
			description: action.getAttribute('aria-description'),
			stillOpen: picker.isVisible,
		}, { disabled: 'true', description: 'Not supported here', stillOpen: true });
	});

	test('comparison footer shows the configured shortcut and the shortcut opens Attempts without selecting a model', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			showPickerHint: constObservable(true),
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models', startCommandId: 'test.compareModels',
			description: constObservable('Run one prompt in parallel and compare results.'),
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: () => { }, back: () => { }, next: () => { }, finish: () => { }, setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const shortcut = KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyM;
		const { picker, popup, selections } = createPicker({ comparison, comparisonKeybinding: shortcut });
		const shortcutLabel = new MockKeybindingService().resolveKeybinding(decodeKeybinding(shortcut, OS)!)[0].getLabel();
		const label = element(popup, '.tabbed-action-list-footer .monaco-button').textContent;
		const toggleLabel = element(popup, '[data-id="comparison"]').getAttribute('aria-label');
		picker.openWithFilter({ startComparison: true });
		assert.deepStrictEqual({
			label,
			addIcon: popup.querySelector('.tabbed-action-list-footer .codicon-add') !== null,
			toggleLabel,
			step: state.get()?.title,
			selections,
			visible: picker.isVisible,
			footer: popup.querySelector('.model-picker-comparison-actions') !== null,
			toggle: popup.querySelector('[data-id="comparison"][aria-pressed="true"]') !== null,
		}, {
			label: `Send Query to Multiple Models (${shortcutLabel})`,
			addIcon: false,
			toggleLabel: `Compare Models (${shortcutLabel})\n\nRun one prompt in parallel and compare results.`,
			step: 'Attempts', selections: [], visible: true, footer: true, toggle: true,
		});
	});

	for (const showHint of [undefined, false, true]) {
		test(`comparison discovery footer is opt-in (${showHint}) and preserves the comparison toggle`, () => {
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state: constObservable(undefined), label: 'Compare Models',
				showPickerHint: showHint === undefined ? undefined : constObservable(showHint),
				start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { popup } = createPicker({ comparison });
			assert.deepStrictEqual({
				hint: !!popup.querySelector('.tabbed-action-list-footer'),
				toggle: !!popup.querySelector('[aria-label="Compare Models"] .codicon-compare'),
			}, { hint: showHint === true, toggle: true });
		});
	}

	test('comparison guidance attaches only outside setup and is disposed on close', () => {
		let renderedButton: HTMLElement | undefined;
		let rendered = 0;
		let disposed = 0;
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			renderToggle: button => {
				renderedButton = button;
				rendered++;
				return toDisposable(() => disposed++);
			},
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => { }, select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { picker, popup } = createPicker({ comparison, realContextView: true });
		const attached = renderedButton === element(popup, '[data-id="comparison"]');
		element(popup, '[data-id="comparison"]').click();
		const duringSetup = { rendered, disposed };
		picker.hide();
		assert.deepStrictEqual({ attached, duringSetup, afterClose: { rendered, disposed } }, {
			attached: true, duringSetup: { rendered: 1, disposed: 1 }, afterClose: { rendered: 1, disposed: 1 },
		});
	});

	for (const dismiss of ['understood', 'escape'] as const) {
		test(`comparison spotlight preserves the real picker through deferred blur and ${dismiss}`, async () => {
			const aborted = disposables.add(new Emitter<void>());
			let guidanceDisposed = 0;
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state: constObservable(undefined), label: 'Compare Models',
				renderToggle: button => {
					const target = markOnboardingTarget(button, 'test.compareModels');
					return toDisposable(() => {
						target.dispose();
						guidanceDisposed++;
						aborted.fire();
					});
				},
				start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { picker, popup, anchor, contextKeyService } = createPicker({ comparison, realContextView: true });
			const toggle = element(popup, '[data-id="comparison"]');
			toggle.focus();
			// Hidden Electron test windows do not emit native focus events.
			toggle.dispatchEvent(new FocusEvent('focus'));
			const previousFocus = document.activeElement;
			const layout = new class extends TestLayoutService {
				override getContainer() { return document.body; }
			}();
			const presentation = disposables.add(new SpotlightPresentation(layout, new TestHostService(), contextKeyService, new TestConfigurationService(), NullTelemetryService, new TestDialogService(), new TestQuickInputService()));
			const scenario: IOnboardingScenario<ISpotlightPayload> = {
				id: 'test.compareModels',
				trigger: { kind: 'auto' },
				presentation: {
					kind: SPOTLIGHT_PRESENTATION_KIND,
					payload: {
						steps: [{
							id: 'compareModels', targetId: 'test.compareModels',
							title: 'Try more than one approach', description: 'Compare models and optionally judge and synthesize their results.',
							nextButtonLabel: 'Understood', allowTargetInteraction: true, advanceOnTargetClick: true, hideNext: false,
						}],
					},
				},
			};
			const shown = new DeferredPromise<void>();
			const result = presentation.run(scenario, {
				targetWindow: dom.getWindow(anchor), onAbort: aborted.event, onDidShow: () => { void shown.complete(); },
			});
			await shown.p;
			const callout = element(document.body, '.spotlight-callout');
			const next = element(callout, '.monaco-button:not([style*="display: none"])');
			toggle.dispatchEvent(new FocusEvent('blur'));
			await timeout(0);
			const afterBlur = {
				pickerVisible: picker.isVisible, calloutVisible: callout.isConnected,
				focusInCallout: callout.contains(document.activeElement), guidanceDisposed,
			};
			if (dismiss === 'understood') {
				next.click();
			} else {
				next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
			}
			const outcome = (await result).outcome;
			await timeout(0);
			const afterDismiss = {
				pickerVisible: picker.isVisible, calloutVisible: callout.isConnected,
				focusRestored: document.activeElement === previousFocus, guidanceDisposed,
			};
			toggle.focus();
			toggle.dispatchEvent(new FocusEvent('focus'));
			anchor.focus();
			toggle.dispatchEvent(new FocusEvent('blur'));
			await timeout(0);
			assert.deepStrictEqual({ afterBlur, outcome, afterDismiss, closedOnBlur: !picker.isVisible, guidanceDisposed }, {
				afterBlur: { pickerVisible: true, calloutVisible: true, focusInCallout: true, guidanceDisposed: 0 },
				outcome: dismiss === 'understood' ? OnboardingOutcome.Completed : OnboardingOutcome.Skipped,
				afterDismiss: { pickerVisible: true, calloutVisible: false, focusRestored: true, guidanceDisposed: 0 },
				closedOnBlur: true, guidanceDisposed: 1,
			});
		});
	}

	test('comparison shortcut contexts follow picker focus without the discovery hint', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			showPickerHint: constObservable(false),
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: () => { }, back: () => { }, next: () => { }, finish: () => { }, setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const result = createPicker({ comparison });
		const shortcutContext = () => {
			const list = element(result.popup, '.monaco-list');
			list.focus();
			const context = result.contextKeyService.getContext(list);
			return {
				available: context.getValue(ModelComparisonAvailableContext.key),
				pickerFocused: context.getValue(ModelComparisonPickerFocusedContext.key),
			};
		};
		const hint = !!result.popup.querySelector('.tabbed-action-list-footer .monaco-button');
		const before = shortcutContext();
		result.picker.openWithFilter({ startComparison: true });
		assert.deepStrictEqual({
			hint,
			before,
			during: shortcutContext(),
		}, {
			hint: false,
			before: { available: true, pickerFocused: true },
			during: { available: true, pickerFocused: true },
		});
	});

	for (const anchorTop of ['50.5px', '400.5px', undefined]) {
		test(`comparison preserves the normal list viewport and stays anchored after reopening (${anchorTop ?? 'bottom'})`, () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
			const summary = observableValue<string | undefined>('summary', undefined);
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary, state, label: 'Compare Models',
				start: () => state.set({
					title: 'Attempts', description: 'Select two or more models to run one prompt in parallel and compare their responses side by side.',
					summary: '', selectedModelIds: [], multiple: true, maxSelections: 10,
					canGoBack: false, canGoNext: false, canFinish: true,
				}, undefined),
				cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
				select: () => { }, setCount: () => { }, back: () => { }, next: () => { },
				finish: () => summary.set('2 Attempts', undefined),
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { picker, popup, anchor, context } = createPicker({
				comparison, realContextView: true, anchorTop,
				models: [...models, ...Array.from({ length: 25 }, (_, index) => model(`Other-${index}`))],
				comparisonModels: anchorTop === '400.5px'
					? [...models, ...Array.from({ length: 50 }, (_, index) => model(`Other-${index}`))]
					: undefined,
				controlModels: { First: { label: 'First', exists: true, featured: true }, Second: { label: 'Second', exists: true, featured: true } },
			});
			anchor.style.left = 'calc(100% - 500px)';
			picker.show(anchor, context);
			const listHeight = () => element(popup, '.monaco-list').offsetHeight;
			popup.style.setProperty('--vscode-strokeThickness', '1px');
			popup.style.setProperty('--vscode-inputOption-activeBackground', 'rgb(10, 20, 30)');
			popup.style.setProperty('--vscode-inputOption-activeBorder', 'rgb(40, 50, 60)');
			const toggleState = () => {
				const toggle = element(popup, '[aria-label="Compare Models"]');
				const style = dom.getWindow(toggle).getComputedStyle(toggle);
				return {
					compare: !!toggle.querySelector('.codicon-compare'), pressed: toggle.getAttribute('aria-pressed'),
					background: style.backgroundColor, border: style.borderColor,
					width: toggle.offsetWidth, height: toggle.offsetHeight,
				};
			};
			const initialToggle = toggleState();
			const initialRows = listHeight();
			const initialModels = listRows(popup);
			element(popup, '[aria-label="Compare Models"]').click();
			const activeToggle = toggleState();
			const bounds = () => element(popup, '.chat-model-picker-widget').getBoundingClientRect();
			const first = bounds();
			const firstRows = listHeight();
			if (!context.comparisonModels) {
				assert.deepStrictEqual(listRows(popup), initialModels);
			}
			element(popup, '[aria-label="Compare Models"]').click();
			assert.deepStrictEqual({
				rows: listRows(popup), height: listHeight(),
				initialToggle, activeToggle, inactiveToggle: toggleState(),
			}, {
				rows: initialModels, height: initialRows,
				initialToggle: { compare: true, pressed: 'false', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', width: 28, height: 28 },
				activeToggle: { compare: true, pressed: 'true', background: 'rgb(10, 20, 30)', border: 'rgb(40, 50, 60)', width: 28, height: 28 },
				inactiveToggle: { compare: true, pressed: 'false', background: 'rgba(0, 0, 0, 0)', border: 'rgba(0, 0, 0, 0)', width: 28, height: 28 },
			});
			element(popup, '[aria-label="Compare Models"]').click();
			element(popup, '.model-picker-comparison-done').click();
			anchor.style.width = '38px';
			picker.show(anchor, context);
			const reopened = bounds();
			// The view lines up with the anchor at the device pixels its edges are painted at, so compare painted edges
			const dpr = dom.getWindow(popup).devicePixelRatio;
			const painted = (value: number) => Math.round(value * dpr);
			const isBesideAnchor = (rect: DOMRect) => painted(rect.bottom) <= painted(anchor.getBoundingClientRect().top) || painted(rect.top) >= painted(anchor.getBoundingClientRect().bottom);
			const isAligned = (rect: DOMRect) => painted(rect.left) === painted(anchor.getBoundingClientRect().left);
			assert.deepStrictEqual({
				initiallyBesideAnchor: isBesideAnchor(first),
				initiallyAligned: isAligned(first),
				sameListViewport: firstRows === initialRows,
				withinViewportCap: firstRows <= Math.floor(dom.getWindow(popup).innerHeight * 0.6),
				stableHeight: reopened.height === first.height,
				stableRows: listHeight() === firstRows,
				aligned: isAligned(reopened),
				besideAnchor: isBesideAnchor(reopened),
				fitsWindow: reopened.top >= 0 && reopened.bottom <= dom.getWindow(popup).innerHeight,
			}, { initiallyBesideAnchor: true, initiallyAligned: true, sameListViewport: true, withinViewportCap: true, stableHeight: true, stableRows: true, aligned: true, besideAnchor: true, fitsWindow: true });
		});
	}

	test('comparison stays vertically anchored when its list fills the fractional space above the trigger', () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select two or more models to compare their responses side by side.',
				summary: '', selectedModelIds: [], multiple: true, maxSelections: 10,
				canGoBack: false, canGoNext: false, canFinish: true,
			}, undefined),
			cancel: () => { }, reset: () => { }, select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const manyModels = Array.from({ length: 25 }, (_, index) => model(`Model-${index}`));
		const { picker, popup, anchor, context, dismiss } = createPicker({
			comparison, realContextView: true, anchorTop: '400.5px', models: manyModels,
			pinnedModelIds: manyModels.map(model => model.identifier),
			controlModels: Object.fromEntries(manyModels.map(model => [model.metadata.id, { label: model.metadata.name, exists: true, featured: true }])),
		});
		dismiss();
		for (const size of [2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36]) {
			anchor.parentElement!.style.setProperty(`--vscode-spacing-size${size * 10}`, `${size}px`);
		}
		anchor.parentElement!.style.setProperty('--vscode-strokeThickness', '1px');
		anchor.parentElement!.style.setProperty('--vscode-fontSize-label1', '13px');
		anchor.style.left = 'calc(100% - 500px)';
		picker.show(anchor, context);
		element(popup, '[aria-label="Compare Models"]').click();
		const bounds = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
		const trigger = anchor.getBoundingClientRect();
		assert.ok(bounds.height > 300, `Expected a constrained list, got ${bounds.height}`);
		// The view lines up with the trigger at the device pixels its edges are painted at
		const dpr = dom.getWindow(popup).devicePixelRatio;
		const painted = (value: number) => Math.round(value * dpr);
		assert.deepStrictEqual({
			aligned: painted(bounds.left) === painted(trigger.left),
			above: painted(bounds.bottom) <= painted(trigger.top),
			fits: bounds.top >= 0,
		}, { aligned: true, above: true, fits: true });
	});

	test('comparison shows every harness tab and selects attempts, judge, and synthesizer across them', () => {
		const copilot = models[0];
		const claude = harnessModel('claude', 'Claude Choice');
		const codex = harnessModel('codex', 'Codex Choice');
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		type ComparisonStepTitle = 'Attempts' | 'Judge' | 'Synthesizer';
		let step: ComparisonStepTitle = 'Attempts';
		const selections: Partial<Record<ComparisonStepTitle, string[]>> = {};
		const update = () => state.set({
			title: step,
			description: `Select ${step.toLowerCase()}.`,
			summary: 'Comparison',
			selectedModelIds: selections[step] ?? [],
			multiple: step === 'Attempts',
			maxSelections: step === 'Attempts' ? 10 : 1,
			canGoBack: step !== 'Attempts',
			canGoNext: step !== 'Synthesizer' && (selections[step]?.length ?? 0) > 0,
			canFinish: true,
			hasNextStep: step !== 'Synthesizer',
		}, undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: update,
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = selections[step] ?? [];
				selections[step] = step === 'Attempts'
					? current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id]
					: current[0] === id ? [] : [id];
				update();
			},
			setCount: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			back: () => {
				step = step === 'Synthesizer' ? 'Judge' : 'Attempts';
				update();
			},
			next: () => {
				step = step === 'Attempts' ? 'Judge' : 'Synthesizer';
				update();
			},
			finish: () => { },
		};
		const { popup } = createPicker({
			models,
			comparisonModels: [...models, claude, codex],
			comparison,
		});
		const tabs = () => Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label'));
		const select = (tab: string, modelLabel: string) => {
			const tabElement = element(popup, `.chat-model-picker-tabbar [aria-label="${tab}"]`);
			if (tabElement.getAttribute('aria-checked') !== 'true') {
				tabElement.click();
			}
			const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(candidate => candidate.querySelector('.title')?.textContent === modelLabel);
			assert.ok(row, modelLabel);
			row.click();
		};
		const before = tabs();
		element(popup, '[aria-label="Compare Models"]').click();
		const comparing = tabs();
		select('Claude', 'Claude Choice');
		select('Copilot', 'First');
		element(popup, '.model-picker-comparison-next').click();
		select('Codex', 'Codex Choice');
		element(popup, '.model-picker-comparison-next').click();
		select('Claude', 'Claude Choice');
		assert.deepStrictEqual({ before, comparing, selections }, {
			before: ['Copilot'],
			comparing: ['Copilot', 'Claude', 'Codex'],
			selections: {
				Attempts: [claude.identifier, copilot.identifier],
				Judge: [codex.identifier],
				Synthesizer: [claude.identifier],
			},
		});
	});

	test('checking a compare-mode model updates the rows in place instead of showing the list again', async () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, status: { text: `${ids.length} selected` } }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup } = createPicker({ comparison });
		element(popup, '[aria-label="Compare Models"]').click();
		// Showing the picker again would replace the list, revealing the checked row at the top.
		const list = element(popup, '.monaco-list');
		element(popup, '.chat-model-picker-model').click();
		await timeout(0);
		assert.deepStrictEqual({
			sameList: popup.querySelector('.monaco-list') === list,
			checked: [...popup.querySelectorAll('.chat-model-picker-comparison-checked .title')].map(title => title.textContent),
			focused: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
			status: popup.querySelector('.model-picker-comparison-status')?.textContent,
		}, { sameList: true, checked: ['First'], focused: 'First', status: '1 selected' });
	});

	test('a compare-mode row reuses the model Details flyout for reasoning effort without disturbing checkbox selection or the single-model path', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const selectedIds: string[] = [];
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				selectedIds.push(id);
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, canFinish: ids.length >= 2 }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			finish: () => { },
		};
		const result = createPicker({ models: [createAutoModel(), ...models], comparison });
		element(result.popup, '[aria-label="Compare Models"]').click();
		// Check the first row ("First").
		element(result.popup, '.chat-model-picker-model').click();
		assert.deepStrictEqual(selectedModels(result.popup), ['First']);
		// Open Details for a different, unchecked row and change its reasoning effort.
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({
			savedEffort: result.values.get(models[1].identifier),
			// The single-model select path must never fire while a comparison is active.
			singleModelSelections: result.selections,
		}, {
			savedEffort: { effort: 'high' },
			singleModelSelections: [],
		});
		goBack(result.popup);
		assert.deepStrictEqual({
			// "First" is still the only checked row; visiting "Second"'s Details did not check it.
			checked: selectedModels(result.popup),
			// comparison.select was called only for the checkbox click, not for the Details save.
			comparisonSelections: selectedIds,
		}, {
			checked: ['First'],
			comparisonSelections: ['copilot/First'],
		});
	});

	test('compare-mode Details use the destination model schema instead of an unsupported active-harness tier', () => {
		const codexModel = harnessModel('codex', 'GPT-6.1 Sol');
		const destinationModel: ILanguageModelChatMetadataAndIdentifier = {
			...codexModel,
			metadata: {
				...codexModel.metadata,
				configurationSchema: {
					properties: {
						thinkingLevel: {
							type: 'string', group: 'navigation', title: 'Effort Level',
							enum: ['medium', 'high'], enumItemLabels: ['Medium', 'High'], default: 'medium',
						},
						contextSize: { type: 'number', group: 'tokens', enum: [272000, 922000], default: 272000 },
					},
				},
			},
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
			select: () => { }, setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const access: IModelConfigurationAccess = {
			getModelConfiguration: () => ({ tier: 'priority', thinkingLevel: 'medium', contextSize: 272000 }),
			getModelConfigurationSchema: () => ({
				properties: {
					tier: {
						type: 'string', group: 'navigation', title: 'Service Tier',
						enum: ['standard', 'priority'], enumItemLabels: ['Standard', 'Priority'], default: 'standard',
					},
					thinkingLevel: {
						type: 'string', group: 'navigation', title: 'Effort Level',
						enum: ['medium', 'high'], enumItemLabels: ['Medium', 'High'], default: 'medium',
					},
					contextSize: { type: 'number', group: 'tokens', enum: [272000, 922000], default: 272000 },
				},
			}),
			getModelConfigurationActions: () => [],
			setModelConfiguration: async () => { },
		};
		const { popup } = createPicker({ models: [destinationModel], comparison, access });

		element(popup, '[aria-label="Compare Models"]').click();
		openDetails(popup, 'GPT-6.1 Sol');
		const controls = Array.from(popup.querySelectorAll('.chat-model-card [role="radio"]'), control => ({
			label: control.textContent?.trim(),
			checked: control.getAttribute('aria-checked'),
		}));

		assert.deepStrictEqual(controls, [
			{ label: 'Medium', checked: 'true' },
			{ label: 'High', checked: 'false' },
			{ label: '272K', checked: 'true' },
			{ label: '1M', checked: 'false' },
		]);
	});

	test('Details still select their model while comparing is available but not started', async () => {
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), label: 'Compare Models',
			state: observableValue<IModelPickerComparisonState | undefined>('comparison', undefined),
			start: () => { }, cancel: () => { }, reset: () => { }, select: () => { },
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			reconcileVariants: () => assert.fail('Ordinary Details must not reconcile an inactive comparison draft'),
		};
		const result = createPicker({ comparison });
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		assert.deepStrictEqual({ selections: result.selections, values: result.values.get(models[1].identifier) }, {
			selections: [models[1].identifier], values: { effort: 'high' },
		});
	});

	test('changing a compared model\'s effort refreshes its row without measuring the popup again', async () => {
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set({
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
			}, undefined),
			cancel: () => state.set(undefined, undefined), reset: () => state.set(undefined, undefined),
			select: id => state.set({ ...state.get()!, selectedModelIds: [id], status: { text: '1 selected' } }, undefined),
			setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
			getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
		};
		const { popup, picker } = createPicker({ comparison });
		element(popup, '[aria-label="Compare Models"]').click();
		element(popup, '.chat-model-picker-model').click();
		await timeout(0);
		openDetails(popup, 'First');
		// Measuring the list again once Details closes resizes the popup, which can push it beside its anchor.
		const refreshes = sinon.spy(TabbedActionListWidget.prototype, 'refreshActiveList');
		try {
			element(popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
			await timeout(0);
			// Saving a model's configuration can also update the model list.
			picker.refresh(models);
		} finally {
			refreshes.restore();
		}
		goBack(popup);
		assert.deepStrictEqual({
			refreshed: refreshes.called,
			measuredAgain: refreshes.args.some(([options]) => !options?.preserveSize),
			summary: popup.querySelector('.chat-model-picker-comparison-checked .action-list-item-toolbar .action-label')?.textContent,
		}, { refreshed: true, measuredAgain: false, summary: 'High · 32K' });
	});

	test('a checked compare-mode row reconciles effort variants and renders a keyboard-native remove control', async () => {
		const attempts: IModelPickerComparisonState = {
			title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
			multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false, hasNextStep: true,
		};
		const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
		const variantsByModel = new Map<string, { configuration: Record<string, string | number | boolean | null>; label: string }[]>();
		const baseConfigurations = new Map<string, Readonly<Record<string, string | number | boolean | null>>>();
		const configurationsEqual = (
			left: Readonly<Record<string, string | number | boolean | null>>,
			right: Readonly<Record<string, string | number | boolean | null>>,
		) => Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key => left[key] === right[key]);
		const comparison: IModelPickerComparison = {
			available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
			start: () => state.set(attempts, undefined),
			cancel: () => state.set(undefined, undefined),
			reset: () => state.set(undefined, undefined),
			select: id => {
				const current = state.get()!;
				const ids = current.selectedModelIds.includes(id) ? current.selectedModelIds.filter(existing => existing !== id) : [...current.selectedModelIds, id];
				state.set({ ...current, selectedModelIds: ids, canFinish: ids.length >= 2, status: { text: `${ids.length} selected` } }, undefined);
			},
			setCount: () => { }, back: () => { }, next: () => { },
			finish: () => { },
			getVariants: modelId => variantsByModel.get(modelId) ?? [],
			addVariant: (modelId, configuration, label, baseConfiguration) => {
				if (baseConfiguration) {
					baseConfigurations.set(modelId, baseConfiguration);
				}
				const existing = variantsByModel.get(modelId) ?? [];
				if (!existing.some(variant => configurationsEqual(variant.configuration, configuration)) && (!baseConfiguration || !configurationsEqual(baseConfiguration, configuration))) {
					variantsByModel.set(modelId, [...existing, { configuration, label }]);
				}
			},
			removeVariant: (modelId, index) => {
				variantsByModel.set(modelId, (variantsByModel.get(modelId) ?? []).filter((_, candidate) => candidate !== index));
			},
			reconcileVariants: (modelId, baseConfiguration) => {
				baseConfigurations.set(modelId, baseConfiguration);
				variantsByModel.set(modelId, (variantsByModel.get(modelId) ?? []).filter(variant => !configurationsEqual(variant.configuration, baseConfiguration)));
			},
		};
		const result = createPicker({ comparison });
		const addableLabels = () => Array.from(result.popup.querySelectorAll('.chat-model-card-comparison-variant-chip.addable'), chip => chip.textContent?.trim());
		const addedLabels = () => Array.from(result.popup.querySelectorAll('.chat-model-card-comparison-variant-chip.added'), chip => chip.textContent?.trim());
		const rowBadge = () => element(result.popup, '.chat-model-picker-model').querySelector('.action-label')?.textContent;

		element(result.popup, '[aria-label="Compare Models"]').click();
		// Check "First" (default effort is Low, from its schema default).
		element(result.popup, '.chat-model-picker-model').click();
		openDetails(result.popup, 'First');
		const beforeAdd = { addable: addableLabels(), added: addedLabels() };

		element(result.popup, '.chat-model-card-comparison-variant-chip.addable').click();
		const afterAdd = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		const firstRemove = element(result.popup, '.chat-model-card-comparison-variant-remove') as HTMLButtonElement;
		const removeControl = { tagName: firstRemove.tagName, type: firstRemove.type };
		goBack(result.popup);
		const badgeAfterAdd = rowBadge();

		openDetails(result.popup, 'First');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		const afterBaseChange = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		element(result.popup, '.chat-model-card-comparison-variant-chip.addable').click();
		(element(result.popup, '.chat-model-card-comparison-variant-remove') as HTMLButtonElement).click();
		const afterRemove = { addable: addableLabels(), added: addedLabels(), stored: comparison.getVariants('copilot/First') };
		goBack(result.popup);

		assert.deepStrictEqual({ beforeAdd, afterAdd, removeControl, badgeAfterAdd, afterBaseChange, afterRemove, badgeAfterRemove: rowBadge() }, {
			beforeAdd: { addable: ['High'], added: [] },
			afterAdd: { addable: [], added: ['High'], stored: [{ configuration: { effort: 'high' }, label: 'High' }] },
			removeControl: { tagName: 'BUTTON', type: 'button' },
			badgeAfterAdd: 'Low · 32K +1',
			afterBaseChange: { addable: ['Low'], added: [], stored: [] },
			afterRemove: { addable: ['Low'], added: [], stored: [] },
			badgeAfterRemove: 'High · 32K',
		});
	});
	for (const committed of [false, true]) {
		for (const dismissal of ['Escape', 'click-away'] as const) {
			test(`${dismissal} cancels working selections without changing ${committed ? 'committed comparison' : 'single-model'} state`, () => {
				const state = observableValue<IModelPickerComparisonState | undefined>('draft', undefined);
				const summary = constObservable(committed ? '2 Attempts' : undefined);
				let cancelled = 0;
				const comparison: IModelPickerComparison = {
					available: constObservable(true), summary, state, label: 'Compare Models',
					start: () => state.set({
						title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: committed ? [models[0].identifier] : [],
						multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
					}, undefined),
					cancel: () => { cancelled++; state.set(undefined, undefined); },
					reset: () => assert.fail('Dismissal must not reset committed state'),
					select: id => state.set({ ...state.get()!, selectedModelIds: [id] }, undefined),
					back: () => { }, next: () => { }, setCount: () => { },
					getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
					finish: () => assert.fail('Dismissal must not commit'),
				};
				const { picker, popup, anchor, context, dismiss, selections } = createPicker({ comparison });
				if (!committed) {
					element(popup, '[aria-label="Compare Models"]').click();
				}
				element(popup, '.chat-model-picker-model').click();
				if (dismissal === 'Escape') {
					element(popup, '.monaco-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
				} else {
					dismiss();
				}
				const closed = { visible: picker.isVisible, state: state.get(), cancelled, selections, summary: comparison.summary.get() };
				picker.show(anchor, context);
				assert.deepStrictEqual({
					closed, reopened: state.get()?.selectedModelIds,
				}, {
					closed: { visible: false, state: undefined, cancelled: 1, selections: [], summary: committed ? '2 Attempts' : undefined },
					reopened: committed ? [models[0].identifier] : undefined,
				});
			});
		}
	}

	/** The active list's rows, with separators prefixed by `--` and followed by their heading. */
	function listRows(popup: HTMLElement): string[] {
		return Array.from(popup.querySelectorAll('.chat-model-picker-tabbed .monaco-list-row'), row => row.classList.contains('separator')
			? `--${row.textContent ?? ''}`
			: row.querySelector('.title')?.textContent ?? '');
	}

	for (const clickSelection of [false, true]) {
		test(`comparison selections preserve typed search text and focused model with ${clickSelection ? 'mouse' : 'keyboard'} selection`, async () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', undefined);
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
				start: () => state.set({
					title: 'Attempts', description: 'Select models.', summary: '2 Attempts', selectedModelIds: [],
					multiple: true, maxSelections: 10, canGoBack: false, canGoNext: true, canFinish: false,
				}, undefined),
				cancel: () => state.set(undefined, undefined),
				reset: () => state.set(undefined, undefined),
				select: id => {
					const draft = state.get()!;
					state.set({ ...draft, selectedModelIds: draft.selectedModelIds.includes(id) ? draft.selectedModelIds.filter(selected => selected !== id) : [...draft.selectedModelIds, id] }, undefined);
				},
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const result = createPicker({ comparison });
			const { picker, popup } = result;
			element(popup, '[aria-label="Compare Models"]').click();
			element(popup, '[data-id="search"]').click();
			const filterInput = popup.querySelector<HTMLInputElement>('input')!;
			filterInput.value = 'Fi';
			filterInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
			const snapshots = [];
			for (const key of [undefined, 'ArrowDown', 'ArrowUp']) {
				const input = popup.querySelector<HTMLInputElement>('input')!;
				if (key) {
					input.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'ArrowDown' ? 40 : 38, bubbles: true }));
				}
				if (clickSelection && !key) {
					const row = element(popup, '.monaco-list-row.focused');
					row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
					row.click();
				} else {
					input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
				}
				await timeout(0);
				snapshots.push({
					filter: popup.querySelector<HTMLInputElement>('input')?.value,
					inputFocused: dom.isActiveElement(input),
					focused: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
					selected: state.get()?.selectedModelIds,
				});
			}
			assert.deepStrictEqual(snapshots, [
				{ filter: 'Fi', inputFocused: true, focused: 'First', selected: [models[0].identifier] },
				{ filter: 'Fi', inputFocused: true, focused: 'Fixed', selected: [models[0].identifier, models[2].identifier] },
				{ filter: 'Fi', inputFocused: true, focused: 'First', selected: [models[2].identifier] },
			]);
			const activeElement = dom.getActiveElement()!;
			const typing = new KeyboardEvent('keydown', { key: 'x', keyCode: 88, bubbles: true, cancelable: true });
			if (activeElement.dispatchEvent(typing) && activeElement instanceof HTMLInputElement) {
				activeElement.value += 'x';
				activeElement.dispatchEvent(new InputEvent('input', { bubbles: true }));
			}
			assert.strictEqual(filterInput.value, 'Fix');
			picker.hide();
			reopen(result);
			element(popup, '[aria-label="Compare Models"]').click();
			element(popup, '[data-id="search"]').click();
			assert.strictEqual(popup.querySelector<HTMLInputElement>('input')?.value, '');
		});
	}

	for (const query of ['', 'Choice']) {
		test(`comparison selections preserve the search viewport (query: "${query}")`, async () => {
			const state = observableValue<IModelPickerComparisonState | undefined>('comparison', {
				title: 'Attempts', description: 'Select models.', summary: '', selectedModelIds: [],
				multiple: true, maxSelections: 10, canGoBack: false, canGoNext: false, canFinish: false,
			});
			const comparison: IModelPickerComparison = {
				available: constObservable(true), summary: constObservable(undefined), state, label: 'Compare Models',
				start: () => { }, cancel: () => state.set(undefined, undefined), reset: () => { },
				select: id => {
					const selectedModelIds = state.get()!.selectedModelIds.includes(id) ? [] : [id];
					state.set({ ...state.get()!, selectedModelIds, canFinish: selectedModelIds.length > 0 }, undefined);
				},
				setCount: () => { }, back: () => { }, next: () => { }, finish: () => { },
				getVariants: () => [], addVariant: () => { }, removeVariant: () => { },
			};
			const { picker, popup } = createPicker({
				comparison, realContextView: true, anchorTop: '400px',
				models: Array.from({ length: 30 }, (_, index) => model(`Choice ${String(index).padStart(2, '0')}`)),
			});
			element(popup, '[data-id="search"]').click();
			const input = popup.querySelector<HTMLInputElement>('input')!;
			input.value = query;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			for (let index = 0; index < 25; index++) {
				input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
			}
			await timeout(0);
			const viewport = () => {
				const { x, y, width, height } = element(popup, '.chat-model-picker-widget').getBoundingClientRect();
				return { x, y, width, height, scroll: element(popup, '.monaco-list-rows').style.top };
			};
			const before = viewport();
			assert.ok(Number.parseFloat(before.scroll) < 0, 'the results are scrolled before selecting a model');
			const row = popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')[1];
			const selectedLabel = row.querySelector('.title')!.textContent;
			for (const checked of [true, false]) {
				const currentRow = [...popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')].find(candidate => candidate.querySelector('.title')?.textContent === selectedLabel)!;
				currentRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
				currentRow.click();
				await timeout(0);
				assert.deepStrictEqual({
					viewport: viewport(),
					query: popup.querySelector<HTMLInputElement>('input')?.value,
					sameInput: popup.querySelector('input') === input,
					inputFocused: dom.isActiveElement(input),
					checked: popup.querySelector('.chat-model-picker-comparison-checked .title')?.textContent,
					doneEnabled: !element(popup, '.model-picker-comparison-done').classList.contains('disabled'),
					visible: picker.isVisible,
				}, { viewport: before, query, sameInput: true, inputFocused: true, checked: checked ? selectedLabel : undefined, doneEnabled: checked, visible: true });
			}
		});
	}

	test('search lists newer model versions first without reversing alphabetical order', () => {
		const models = [
			['gpt-5.6-sol', 'GPT-5.6 Sol'],
			['gpt-6-sol', 'GPT-6 Sol'],
			['gpt-6.1-sol', 'GPT-6.1 Sol'],
			['claude-sonnet-5', 'Claude Sonnet 5'],
		].map(([id, name]) => {
			const entry = model(id);
			return { ...entry, metadata: { ...entry.metadata, name } };
		});
		const { popup } = createPicker({ models, selectedModelId: models[2].identifier, pinnedModelIds: models.map(model => model.identifier) });
		element(popup, '[data-id="search"]').click();
		const input = popup.querySelector<HTMLInputElement>('input')!;
		const results = ['', 'sol'].map(query => {
			input.value = query;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			return [...popup.querySelectorAll('.chat-model-picker-model .title')].map(title => title.textContent);
		});
		assert.deepStrictEqual(results, [
			['Claude Sonnet 5', 'GPT-6.1 Sol', 'GPT-6 Sol', 'GPT-5.6 Sol'],
			['GPT-6.1 Sol', 'GPT-6 Sol', 'GPT-5.6 Sol'],
		]);
	});

	test('idempotent filtered opening focuses the exact row without selecting it', () => {
		const a = model('same');
		const b = { ...model('same'), identifier: 'codex/target', metadata: { ...a.metadata, vendor: 'codex', modelPickerGroup: { id: 'copilot', label: 'GitHub Copilot' } } };
		const { picker, popup, selections } = createPicker({ models: [a, b] });
		picker.openWithFilter({ initialFilterValue: 'same', initialFocusItemId: b.identifier });
		picker.openWithFilter({ initialFilterValue: 'same', initialFocusItemId: b.identifier });
		const input = popup.querySelector<HTMLInputElement>('input');
		assert.deepStrictEqual({ visible: picker.isVisible, query: input?.value, selections }, { visible: true, query: 'same', selections: [] });
		assert.ok(popup.querySelector('.monaco-list-row.focused'));
	});

	for (const required of [false, true]) {
		test(`agent ${required ? 'required' : 'preferred'} badges preserve exact-ID precedence over aliases`, () => {
			const sonnet = model('sonnet');
			const exact = { ...sonnet, identifier: 'sonnet', metadata: { ...sonnet.metadata, name: 'Exact Sonnet' } };
			const alias = model('alias');
			const { popup } = createPicker({
				models: [exact, { ...alias, metadata: { ...alias.metadata, name: 'sonnet' } }],
				agentModelPreferences: { models: ['sonnet'], required },
			});
			const rows = Array.from(popup.querySelectorAll('.monaco-list-row'));
			assert.deepStrictEqual({
				visible: rows.filter(row => row.textContent?.includes('Agent ')).map(row => row.querySelector('.title')?.textContent),
				accessible: rows.filter(row => row.getAttribute('aria-label')?.includes(required ? 'Agent Required' : 'Agent Preferred')).map(row => row.getAttribute('aria-label')?.includes('Exact Sonnet')),
			}, { visible: ['Exact Sonnet'], accessible: [true] });
		});

		test(`announces authored models as agent ${required ? 'required' : 'preferred'} after an override`, () => {
			const { popup } = createPicker({
				agentModelPreferences: { models: ['First'], required },
				selectedModelId: models[1].identifier,
			});
			const rows = Array.from(popup.querySelectorAll('.monaco-list-row'));
			assert.deepStrictEqual(rows.filter(row => row.textContent?.includes('Agent ')).map(row => ({
				preferred: row.textContent?.includes('First'),
				label: row.getAttribute('aria-label')?.includes(required ? 'Agent Required' : 'Agent Preferred'),
			})), [{ preferred: true, label: true }]);
		});
	}

	for (const activation of ['click', 'Enter', 'Space'] as const) {
		test(`required models link opens the agent definition with ${activation}`, () => {
			const uri = URI.file('/agents/review.agent.md');
			const { popup, picker, openedEditors, selections } = createPicker({
				agentModelPreferences: { models: ['First'], required: true, source: { name: 'Review', uri } },
				cacheWarm: true,
			});
			const link = element(popup, '.chat-model-picker-agent-notice a');
			const label = link.textContent;
			const cacheHint = popup.textContent?.includes('Changing options resets the prompt cache.');
			if (activation === 'click') {
				link.click();
			} else {
				link.dispatchEvent(new KeyboardEvent('keydown', { key: activation === 'Enter' ? 'Enter' : ' ', keyCode: activation === 'Enter' ? 13 : 32, bubbles: true }));
			}
			assert.deepStrictEqual({ label, cacheHint, visible: picker.isVisible, opened: openedEditors, selections }, {
				label: 'Models defined by Review', cacheHint: true, visible: false, opened: [{ resource: uri, options: { override: 'default' } }], selections: [],
			});
		});
	}

	test('required models without a source still explain the restriction', () => {
		const { popup } = createPicker({ agentModelPreferences: { models: ['First'], required: true } });
		const notice = element(popup, '.chat-model-picker-agent-notice');
		assert.deepStrictEqual({ text: notice.textContent, link: !!notice.querySelector('a') }, {
			text: 'Models defined by the current agent', link: false,
		});
	});

	for (const required of [false, true]) {
		test(`agent ${required ? 'required' : 'preferred'} models ${required ? 'are all listed' : 'keep the shortlist'} when the picker opens`, () => {
			const older = model('example-5.5');
			const newer = model('example-5.6');
			const { popup } = createPicker({
				models: [older, newer],
				selectedModelId: newer.identifier,
				agentModelPreferences: { models: [older.metadata.id, newer.metadata.id], required },
			});
			assert.deepStrictEqual(listRows(popup), required ? ['example-5.6', 'example-5.5'] : ['example-5.6', 'Other Models']);
		});
	}

	test('preferred models do not show a required-model explanation', () => {
		const { popup } = createPicker({ agentModelPreferences: { models: ['First'], required: false } });
		assert.strictEqual(popup.querySelector('.chat-model-picker-agent-notice'), null);
	});

	test('remembers whether Other Models was expanded when the picker reopens', async () => {
		const older = model('example-5.5');
		const newer = model('example-5.6');
		const result = createPicker({ models: [older, newer], selectedModelId: newer.identifier });
		const toggleOtherModels = async () => {
			element(result.popup, '.chat-model-picker-section-toggle').click();
			await timeout(0);
		};
		const initial = listRows(result.popup);
		await toggleOtherModels();
		result.picker.hide();
		reopen(result);
		const reopenedExpanded = listRows(result.popup);
		await toggleOtherModels();
		result.picker.hide();
		reopen(result);
		assert.deepStrictEqual({ initial, reopenedExpanded, reopenedCollapsed: listRows(result.popup), selections: result.selections }, {
			initial: ['example-5.6', 'Other Models'],
			reopenedExpanded: ['example-5.6', 'Other Models', 'example-5.5'],
			reopenedCollapsed: ['example-5.6', 'Other Models'],
			selections: [],
		});
	});

	for (const target of ['list', 'search', 'details', 'detailsControl', 'back'] as const) {
		test(`Escape from ${target} closes the picker in one step`, () => {
			const { picker, popup, selections } = createPicker({ models: [...models, createAutoModel()] });
			let hidden = 0;
			disposables.add(picker.onDidHide(() => hidden++));
			if (target === 'search') {
				element(popup, '[data-id="search"]').click();
			} else if (target === 'details' || target === 'detailsControl' || target === 'back') {
				openDetails(popup, 'First');
			}
			const selectors = {
				list: '.monaco-list',
				search: 'input',
				details: '.tabbed-action-list-details',
				detailsControl: '.tabbed-action-list-details [role="radio"]',
				back: '[aria-label^="Back to Models"]',
			};
			const control = element(popup, selectors[target]);
			control.focus();
			control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
			assert.deepStrictEqual({ visible: picker.isVisible, remainingContent: popup.childElementCount, hidden, selections }, {
				visible: false, remainingContent: 0, hidden: 1, selections: [],
			});
		});
	}

	for (const scenario of [
		{ name: 'no configured default', expected: [] },
		{ name: 'a personal default', userDefault: 'First', expected: [] },
		{ name: 'a blank policy', policyDefault: '  ', expected: [] },
		{ name: 'the selected managed default', policyDefault: '  First  ', expected: ['First'] },
		{ name: 'a per-chat override', policyDefault: 'Second', expected: ['Second'] },
		{ name: 'an unavailable managed default', policyDefault: 'Unavailable', expected: [] },
		{ name: 'Auto as the managed default', models: [createAutoModel(), ...models], policyDefault: 'auto', expected: ['Auto'], selected: ['Auto'] },
		{ name: 'Auto overriding the managed default', models: [createAutoModel(), ...models], policyDefault: 'First', expected: ['First'], selected: ['Auto'] },
		...[
			{ name: 'a host-only managed default', policyDefault: undefined, managedModel: true, expected: ['Second'] },
			{ name: 'a host default overriding local policy', policyDefault: 'First', managedModel: true, expected: ['Second'] },
			{ name: 'local policy when only host configuration is managed', policyDefault: 'First', managedModel: false, expected: ['First'] },
		].map(scenario => ({
			...scenario,
			selected: ['First'],
			models: models.map(candidate => candidate.metadata.name === 'Second'
				? { ...candidate, metadata: { ...candidate.metadata, managedModelDefaults: { model: scenario.managedModel, keys: ['reasoningEffort'] } } }
				: candidate),
		})),
		...[false, true].map(pinned => ({
			name: `an older managed default ${pinned ? 'pinned' : 'in the shortlist'}`,
			models: [model('example-5.5'), model('example-5.6')],
			policyDefault: 'example-5.5', selectedModelId: 'copilot/example-5.6',
			pinnedModelIds: pinned ? ['copilot/example-5.5'] : [],
			expected: ['example-5.5'], selected: ['example-5.6'],
		})),
	]) {
		test(`badges ${scenario.name} without changing the selection`, () => {
			const { popup, selections } = createPicker(scenario);
			assert.deepStrictEqual({
				defaults: defaultBadgeModels(popup),
				selected: selectedModels(popup),
				selections,
			}, { defaults: scenario.expected, selected: scenario.selected ?? ['First'], selections: [] });
		});
	}

	test('keeps the pill on the default when selection changes and refreshes open Details when policy changes', async () => {
		const { picker, popup, configurationService, selections } = createPicker({ policyDefault: 'First' });
		picker.setSelectedModel('copilot/Second');
		const overridden = defaultBadgeModels(popup);
		await configurationService.setUserConfiguration(ChatConfiguration.DefaultModel, 'Second');
		const change = upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: section => section === ChatConfiguration.DefaultModel });
		configurationService.onDidChangeConfigurationEmitter.fire(change);
		const changedPolicy = defaultBadgeModels(popup);
		openDetails(popup, 'Second');
		const explanation = popup.querySelector('.chat-model-card-org-default')?.textContent;
		configurationService.managed = false;
		configurationService.onDidChangeConfigurationEmitter.fire(change);
		const unmanagedDetails = popup.querySelector('.chat-model-card-org-default');
		const focusedControl = document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label');
		goBack(popup);
		assert.deepStrictEqual({ overridden, changedPolicy, explanation, unmanagedDetails, focusedControl, unmanaged: defaultBadgeModels(popup), selections }, {
			overridden: ['First'], changedPolicy: ['Second'],
			explanation: 'Your organization sets Second as the default for new chats. You can choose another model for this chat.',
			unmanagedDetails: null, focusedControl: 'Effort Level', unmanaged: [], selections: [],
		});
	});

	test('explains the organization default by mode and refreshes open Details when managed settings change', () => {
		const organization = { [COPILOT_TOP_LEVEL_MODEL_KEY]: 'Second' };
		const { popup, setManagedSettings, selections } = createPicker({ managedSettings: { ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'soft' } });
		const badged = defaultBadgeModels(popup);
		openDetails(popup, 'Second');
		const explanation = () => popup.querySelector('.chat-model-card-org-default')?.textContent ?? null;
		const soft = explanation();
		setManagedSettings({ ...organization, [COPILOT_MODEL_DEFAULT_MODE_KEY]: 'last-used' });
		const lastUsed = explanation();
		setManagedSettings({});
		const unmanaged = explanation();
		goBack(popup);
		assert.deepStrictEqual({ badged, soft, lastUsed, unmanaged, unmanagedBadges: defaultBadgeModels(popup), selections }, {
			badged: ['Second'],
			soft: 'Your organization sets Second as the default for new chats. If you set your own default model, new chats start on it instead.',
			lastUsed: 'Your organization sets Second as the default for new chats. New chats start on your own default model or the model you last chose, if you have one.',
			unmanaged: null, unmanagedBadges: [], selections: [],
		});
	});

	test('refreshes the policy badge and the Auto row when models arrive or leave', () => {
		const { picker, popup, selections } = createPicker({ policyDefault: 'Late' });
		const state = () => ({ defaults: defaultBadgeModels(popup), auto: listRows(popup).includes('Auto') });
		const initial = state();
		picker.refresh([...models, model('Late'), createAutoModel()]);
		const added = state();
		picker.refresh(models);
		assert.deepStrictEqual({ initial, added, removed: state(), selections }, {
			initial: { defaults: [], auto: false },
			added: { defaults: ['Late'], auto: true },
			removed: { defaults: [], auto: false }, selections: [],
		});
	});

	for (const badge of ['25% off', 'Retiring', 'Copilot']) {
		test(`keeps ${badge} beside the organization-default pill`, () => {
			const first = model('First');
			const { popup } = createPicker({
				policyDefault: 'First',
				models: [{
					...first,
					metadata: {
						...first.metadata,
						promo: badge !== 'Copilot' ? { id: 'promo', discountPercent: 25, message: 'Discounted for a limited time.' } : undefined,
						warningText: badge === 'Retiring' ? { model_pending_deprecation: 'This model is retiring soon.' } : undefined,
					},
				}],
			});
			if (badge === 'Copilot') {
				element(popup, '[data-id="search"]').click();
			}
			const row = element(popup, '.chat-model-picker-org-default-badge').closest('.monaco-list-row')!;
			assert.deepStrictEqual({
				badges: Array.from(row.querySelectorAll('.action-item-badge'), badge => badge.textContent),
				configurationReadout: row.querySelector('.action-list-item-toolbar .action-label')?.textContent,
				accessible: row.getAttribute('aria-label')?.includes(`${badge}, Org default`),
				hover: row.getAttribute('title')?.includes('Your organization sets First as the default for new chats.'),
				configurationHover: row.getAttribute('title')?.includes('Low'),
			}, {
				badges: [badge, 'Org default'],
				configurationReadout: 'Low · 32K',
				accessible: true,
				hover: true,
				configurationHover: true,
			});
		});
	}

	test('badges a collapsed speed pair and names the actual organization-default variant in Details', () => {
		const { picker, popup, selections } = createPicker({
			policyDefault: 'example-2.5-fast',
			models: [models[0], model('example-2.5'), model('example-2.5-fast')],
		});
		const standard = defaultBadgeModels(popup);
		openDetails(popup, 'example-2.5');
		const explanation = popup.querySelector('.chat-model-card-org-default')?.textContent;
		goBack(popup);
		picker.setSelectedModel('copilot/example-2.5-fast');
		assert.deepStrictEqual({ standard, explanation, fast: defaultBadgeModels(popup), selections }, {
			standard: ['example-2.5'],
			explanation: 'Your organization sets example-2.5-fast as the default for new chats. You can choose another model for this chat.',
			fast: ['example-2.5-fast'],
			selections: [],
		});
	});

	function chooseOption(popup: HTMLElement, label: string): void {
		const option = Array.from(popup.querySelectorAll<HTMLElement>('.tabbed-action-list-details [role="radio"]')).find(option => option.textContent === label);
		assert.ok(option, label);
		option.click();
	}

	function selectRow(popup: HTMLElement, label: string): void {
		const row = Array.from(popup.querySelectorAll<HTMLElement>('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === label);
		assert.ok(row, label);
		row.click();
	}

	/** Reopens the picker on the latest selection, as the chat input does. */
	function reopen(result: ReturnType<typeof createPicker>): void {
		result.picker.show(result.anchor, { ...result.context, selectedModelId: result.selections.at(-1) ?? result.context.selectedModelId });
	}

	test('rapid tier edits save in order and report the actual previous values', async () => {
		const auto = createAutoModel();
		const pending = new DeferredPromise<void>();
		const writes: IStringDictionary<unknown>[] = [];
		const result = createPicker({
			models: [auto, ...models],
			beforeSave: async next => { writes.push(next); await pending.p; },
		});
		openDetails(result.popup, 'Auto');
		chooseOption(result.popup, 'Intelligence');
		chooseOption(result.popup, 'Efficiency');
		await timeout(0);
		const before = [...writes];
		await pending.complete();
		await timeout(0);
		const open = !!result.popup.querySelector('.tabbed-action-list-details');
		goBack(result.popup);
		const changes = result.configurationChanges.map(([, , , from, to]) => ({ from, to }));
		const readout = result.popup.querySelector('.chat-model-picker-model[aria-checked="true"] .action-label')?.textContent;
		assert.deepStrictEqual({ open, before, writes, changes, selected: selectedModels(result.popup), readout, selections: result.selections }, {
			open: true,
			before: [{ tier: 'intelligence' }],
			writes: [{ tier: 'intelligence' }, { tier: 'efficiency' }],
			changes: [{ from: 'balance', to: 'intelligence' }, { from: 'intelligence', to: 'efficiency' }],
			selected: ['Auto'], readout: 'Efficiency', selections: [],
		});
	});

	for (const start of ['Auto', 'another provider\'s model'] as const) {
		test(`failed tier saves from ${start} are reported without changing the selected model or preference`, async () => {
			const failure = new Error('Cannot save the routing preference.');
			const auto = createAutoModel();
			const local = model('Local');
			const ollama = { ...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' } };
			const result = createPicker({ models: [auto, ...models, ollama], beforeSave: async () => { throw failure; } });
			if (start !== 'Auto') {
				result.picker.show(result.anchor, { ...result.context, selectedModelId: ollama.identifier });
				element(result.popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
			}
			const reported: Error[] = [];
			const previousHandler = errorHandler.getUnexpectedErrorHandler();
			setUnexpectedErrorHandler(error => reported.push(error));
			try {
				openDetails(result.popup, 'Auto');
				chooseOption(result.popup, 'Intelligence');
				await timeout(0);
			} finally {
				setUnexpectedErrorHandler(previousHandler);
			}
			result.picker.hide();
			result.picker.show(result.anchor, { ...result.context, selectedModelId: start === 'Auto' ? auto.identifier : ollama.identifier });
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Copilot"]').click();
			assert.deepStrictEqual({
				reported,
				changes: result.configurationChanges,
				selected: selectedModels(result.popup),
				readout: element(result.popup, '[aria-label^="Auto Details"]').textContent,
				selections: result.selections,
			}, { reported: [failure], changes: [], selected: start === 'Auto' ? ['Auto'] : [], readout: 'Balance', selections: [] });
		});
	}

	for (const newScope of [false, true]) {
		test(`pending Auto tier saves cannot override ${newScope ? 'a reopened picker with a new scope' : 'a model chosen since'}`, async () => {
			const auto = createAutoModel();
			const pending = new DeferredPromise<void>();
			const result = createPicker({ models: [auto, ...models], selectedModelId: models[0].identifier, beforeSave: () => pending.p });
			openDetails(result.popup, 'Auto');
			chooseOption(result.popup, 'Intelligence');
			goBack(result.popup);
			if (newScope) {
				result.picker.hide();
				result.picker.show(result.anchor, {
					...result.context, selectedModelId: models[0].identifier,
					configurationAccess: {
						getModelConfiguration: () => undefined,
						getModelConfigurationActions: () => [],
						setModelConfiguration: async () => assert.fail('The new scope must not receive the old write'),
					},
				});
			} else {
				selectRow(result.popup, 'Second');
				reopen(result);
			}
			await pending.complete();
			await timeout(0);
			assert.deepStrictEqual({
				values: result.values.get(auto.identifier),
				selected: selectedModels(result.popup),
				selections: result.selections,
			}, { values: { tier: 'intelligence' }, selected: [newScope ? 'First' : 'Second'], selections: newScope ? [] : [models[1].identifier] });
		});
	}

	test('Auto leads only the Copilot tab, and search finds it', () => {
		const auto = createAutoModel();
		const local = model('Local');
		const result = createPicker({
			policyDefault: 'auto', models: [...models, auto, {
				...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' },
			}]
		});
		const initial = { rows: listRows(result.popup), selected: selectedModels(result.popup), defaults: defaultBadgeModels(result.popup) };
		const autoRow = element(result.popup, '[aria-label^="Auto Details"]').closest('.monaco-list-row')!;
		const autoRowA11y = { hasPopup: autoRow.getAttribute('aria-haspopup'), badge: autoRow.querySelector('.action-item-badge')?.textContent };
		selectRow(result.popup, 'Auto');
		const closed = !result.picker.isVisible;
		reopen(result);
		const reopened = selectedModels(result.popup);
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
		const otherProvider = listRows(result.popup);
		element(result.popup, '[data-id="search"]').click();
		const input = result.popup.querySelector<HTMLInputElement>('input')!;
		input.value = 'Auto';
		input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		const searchResults = Array.from(result.popup.querySelectorAll('.chat-model-picker-model .title'), title => title.textContent);
		selectRow(result.popup, 'Auto');
		assert.deepStrictEqual({ initial, autoRowA11y, closed, reopened, otherProvider, searchResults, selections: result.selections }, {
			initial: { rows: ['Auto', '--', 'First', 'Fixed', 'Second'], selected: ['First'], defaults: ['Auto'] },
			autoRowA11y: { hasPopup: 'dialog', badge: '10% discount' },
			closed: true,
			reopened: ['Auto'],
			otherProvider: ['Local'],
			searchResults: ['Auto'],
			selections: [auto.identifier, auto.identifier],
		});
	});

	for (const showUnavailable of [false, true]) {
		test(`version requirements stay scoped to built-in models with unavailable suggestions ${showUnavailable ? 'shown' : 'hidden'}`, () => {
			const gated = model('Gated');
			const compatible = model('Compatible');
			const byok = { ...gated, identifier: 'ollama/Gated', metadata: { ...gated.metadata, name: 'BYOK Gated', vendor: 'ollama' } };
			const result = createPicker({
				models: [gated, compatible, byok],
				selectedModelId: compatible.identifier,
				showUnavailable,
				controlModels: {
					Gated: { label: 'Gated', exists: true, featured: true, minVSCodeVersion: '99.0.0' },
					Compatible: { label: 'Compatible', exists: true, featured: true },
				},
			});
			const gatedRow = Array.from(result.popup.querySelectorAll<HTMLElement>('.monaco-list-row'))
				.find(row => row.querySelector('.title')?.textContent === 'Gated')!;
			const update = gatedRow.textContent?.includes('Update Teenva Coder');
			gatedRow.click();
			const gatedSelections = [...result.selections];
			reopen(result);
			selectRow(result.popup, 'Compatible');
			reopen(result);
			element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			const byokRows = listRows(result.popup);
			element(result.popup, '.monaco-list-row:not(.separator)').click();

			assert.deepStrictEqual({ update, gatedSelections, byokRows, selections: result.selections }, {
				update: true,
				gatedSelections: [],
				byokRows: ['BYOK Gated'],
				selections: [compatible.identifier, byok.identifier],
			});
		});
	}

	test('an admin-locked model links Contact Admin to the organization help page when one is set, else to GitHub settings', () => {
		const adminLink = (organizationSupport?: IModelPickerOrganizationSupport, manageSettingsUrl?: string) => {
			const result = createPicker({
				entitlement: ChatEntitlement.Business,
				showUnavailable: true,
				controlModels: { locked: { label: 'Locked', featured: true, exists: false } },
				organizationSupport,
				manageSettingsUrl,
			});
			const row = element(result.popup, '.chat-model-picker-unavailable');
			const link = row.querySelector<HTMLElement>('.description a');
			const state = { text: row.querySelector('.description')?.textContent, href: link?.dataset.href, title: link?.title };
			result.picker.hide();
			return state;
		};
		const support = { url: 'https://example.com/help(copilot)?topic=foo\\_bar', tooltip: 'Opens your organization\'s help page (example.com)' };
		assert.deepStrictEqual({
			noLink: adminLink(),
			githubFallback: adminLink(undefined, 'https://github.com/settings/copilot/features'),
			withSupport: adminLink(support, 'https://github.com/settings/copilot/features'),
		}, {
			noLink: { text: 'Contact Admin', href: undefined, title: undefined },
			githubFallback: { text: 'Contact Admin', href: 'https://github.com/settings/copilot/features', title: 'https://github.com/settings/copilot/features' },
			withSupport: { text: 'Contact Admin', href: 'https://example.com/help%28copilot%29?topic=foo%5C_bar', title: 'Opens your organization\'s help page (example.com)' },
		});
	});

	test('without models the Copilot tab explains why, with the placeholder\'s own icon and action and nothing to search', () => {
		let trustRequests = 0;
		const result = createPicker({
			models: [],
			providerPlaceholders: [{
				vendor: 'copilot',
				label: 'Restricted Mode',
				icon: Codicon.workspaceUntrusted,
				message: 'Trust this workspace to enable models.',
				action: { label: 'Trust Workspace', run: () => trustRequests++ },
			}],
		});
		const welcome = element(result.popup, '.chat-model-picker-welcome');
		element(welcome, '.monaco-button').click();
		assert.deepStrictEqual({
			tabs: Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			icon: !!welcome.querySelector(`.chat-model-picker-welcome-icon${ThemeIcon.asCSSSelector(Codicon.workspaceUntrusted)}`),
			text: Array.from(welcome.querySelectorAll('.chat-model-picker-welcome-title, .chat-model-picker-welcome-message, .monaco-button'), part => part.textContent),
			tabBarActions: Array.from(result.popup.querySelectorAll<HTMLElement>('.tabbed-action-list-tabbar-action'))
				.filter(action => action.style.display !== 'none')
				.map(action => action.dataset.id),
			trustRequests,
		}, {
			tabs: ['Copilot'],
			icon: true,
			text: ['Restricted Mode', 'Trust this workspace to enable models.', 'Trust Workspace'],
			tabBarActions: [],
			trustRequests: 1,
		});
	});

	test('Auto-only plans list Auto beside unavailable models and retain provider navigation', () => {
		const result = createPicker({
			models: [createAutoModel()],
			showUnavailable: true,
			controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
			providerPlaceholders: [{ vendor: 'ollama', label: 'Ollama', message: 'Add a model.' }],
		});
		const initial = {
			tabs: Array.from(result.popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label')),
			selected: selectedModels(result.popup),
			unavailable: result.popup.textContent?.includes('Locked Model'),
		};
		element(result.popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
		assert.deepStrictEqual({ initial, emptyProvider: !!result.popup.querySelector('.tabbed-action-list-empty'), selections: result.selections }, {
			initial: { tabs: ['Copilot', 'Ollama'], selected: ['Auto'], unavailable: true },
			emptyProvider: true,
			selections: [],
		});
	});

	test('Free and Student plans head the models that Auto-only access lacks as upgrades, below Auto', () => {
		const rows = [ChatEntitlement.Free, ChatEntitlement.EDU].map(entitlement => listRows(createPicker({
			models: [createAutoModel()],
			entitlement,
			showUnavailable: true,
			controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
		}).popup));
		assert.deepStrictEqual(rows, Array(2).fill(['Auto', '--Upgrade for More Models', 'Locked Model']));
	});

	test('Free and Student plans keep the Copilot tab for upgrades when Copilot relays no selectable model', () => {
		const local = model('Local');
		const result = Object.fromEntries([ChatEntitlement.Free, ChatEntitlement.EDU, ChatEntitlement.Pro].map(entitlement => {
			const { popup, selections } = createPicker({
				models: [{ ...local, identifier: 'ollama/local', metadata: { ...local.metadata, vendor: 'ollama' } }],
				selectedModelId: createAutoModel().identifier,
				entitlement,
				showUnavailable: true,
				controlModels: { locked: { label: 'Locked Model', exists: false, featured: true } },
			});
			const tabs = Array.from(popup.querySelectorAll('.chat-model-picker-tabbar [role="radio"]'), tab => tab.getAttribute('aria-label'));
			const initialRows = listRows(popup);
			element(popup, '.chat-model-picker-tabbar [aria-label="Ollama"]').click();
			return [ChatEntitlement[entitlement], { tabs, initialRows, providerRows: listRows(popup), selections }];
		}));
		assert.deepStrictEqual(result, {
			Free: { tabs: ['Copilot', 'Ollama'], initialRows: ['--Upgrade for More Models', 'Locked Model'], providerRows: ['Local'], selections: [] },
			EDU: { tabs: ['Copilot', 'Ollama'], initialRows: ['--Upgrade for More Models', 'Locked Model'], providerRows: ['Local'], selections: [] },
			Pro: { tabs: ['Ollama'], initialRows: ['Local'], providerRows: ['Local'], selections: [] },
		});
	});

	for (const { name, routing, requested, expected } of [
		{ name: 'Auto with configuration', routing: [createAutoModel()], requested: 'auto', expected: { model: 'Auto', groups: ['Optimize for'] } },
		{ name: 'Auto without a schema', routing: [model('auto', false)], requested: 'auto', expected: { model: 'auto', groups: [] } },
	]) {
		test(`${name} opens ${expected.model}'s Details from the chat input, the list, and search`, () => {
			const { picker, popup, anchor, context, selections } = createPicker({ models: [...routing, ...models], details: `copilot/${requested}` });
			const details = () => {
				const page = popup.querySelector('.tabbed-action-list-details');
				return page ? {
					dialog: page.getAttribute('aria-label'),
					model: page.querySelector('.chat-model-card-name')?.textContent,
					groups: Array.from(page.querySelectorAll('[role="radiogroup"]'), group => group.getAttribute('aria-label')),
				} : undefined;
			};
			const direct = details();
			if (direct) {
				goBack(popup);
			}
			const label = expected.model;
			const listAction = !!popup.querySelector(`[aria-label^="${label} Details"]`);
			element(popup, '[data-id="search"]').click();
			const input = popup.querySelector<HTMLInputElement>('input')!;
			input.value = label;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			const searchAction = !!popup.querySelector(`[aria-label^="${label} Details"]`);
			picker.hide();
			picker.show(anchor, context, `copilot/${requested}`, true);
			const expectedDetails = { dialog: `${expected.model} Details`, ...expected };
			assert.deepStrictEqual({ direct, listAction, searchAction, reopened: details(), selections }, {
				direct: expectedDetails, listAction: true, searchAction: true, reopened: expectedDetails, selections: [],
			});
		});
	}

	test('configuration readouts are visible for the current model and keyboard focus, not pointer-only focus', () => {
		const { popup } = createPicker({ models: models.slice(0, 2) });
		const widget = element(popup, '.chat-model-picker-widget');
		const current = element(popup, '[aria-label^="First Details"]');
		const other = element(popup, '[aria-label^="Second Details"]');
		const visibility = (button: HTMLElement) => dom.getWindow(button).getComputedStyle(button).visibility;
		const initial = { current: visibility(current), other: visibility(other) };
		other.closest('.monaco-list-row')!.classList.add('focused');
		const pointerFocus = visibility(other);
		widget.classList.add('keyboard-navigation');
		const keyboardFocus = visibility(other);
		widget.classList.remove('keyboard-navigation');
		assert.deepStrictEqual({ initial, pointerFocus, keyboardFocus, afterKeyboard: visibility(other) }, {
			initial: { current: 'visible', other: 'hidden' },
			pointerFocus: 'hidden',
			keyboardFocus: 'visible',
			afterKeyboard: 'hidden',
		});
	});

	test('all rows offer effective values as a configuration button without selecting the model', () => {
		const unknown = model('Unknown', false);
		const result = createPicker({
			models: [...models, {
				...unknown, metadata: { ...unknown.metadata, maxContextWindowTokens: undefined, maxInputTokens: 0, maxOutputTokens: 0 },
			}]
		});
		const rows = Array.from(result.popup.querySelectorAll('.chat-model-picker-model'), row => ({
			name: row.querySelector('.title')?.textContent,
			summary: row.querySelector('.action-label')?.textContent,
			details: row.querySelector('.action-label')?.getAttribute('aria-label'),
			infoIcon: !!row.querySelector('.action-list-item-toolbar .codicon-info'),
		}));
		openDetails(result.popup, 'Unknown');
		assert.deepStrictEqual({
			rows,
			selections: result.selections,
			information: result.popup.querySelector('.chat-model-card-description')?.textContent?.trim(),
			settings: result.popup.querySelectorAll('.tabbed-action-list-details [role="radiogroup"]').length,
			hoverPanels: result.popup.querySelectorAll('.chat-model-card-panel').length,
		}, {
			rows: [
				{ name: 'First', summary: 'Low · 32K', details: 'First Details, Low · 32K', infoIcon: false },
				{ name: 'Fixed', summary: '200K', details: 'Fixed Details, 200K', infoIcon: false },
				{ name: 'Second', summary: 'Low · 32K', details: 'Second Details, Low · 32K', infoIcon: false },
				{ name: 'Unknown', summary: 'Details', details: 'Unknown Details', infoIcon: false },
			],
			selections: [], information: 'Model information.', settings: 0, hoverPanels: 0,
		});
	});

	for (const [key, keyCode] of [['Enter', 13], [' ', 32]] as const) {
		test(`the configuration readout opens with ${key === ' ' ? 'Space' : key} and restores focus on Back`, async () => {
			const { popup, selections } = createPicker();
			const button = element(popup, '[role="button"][aria-label^="First Details"]');
			button.focus();
			button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
			button.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
			button.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
			await timeout(0);
			const focusedControl = document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label');
			goBack(popup);
			assert.deepStrictEqual({
				focusedControl,
				restoredFocus: document.activeElement?.getAttribute('aria-label'),
				selections,
			}, { focusedControl: 'Effort Level', restoredFocus: 'First Details, Low · 32K', selections: [] });
		});
	}

	test('direct details retain the configuration warning and a working Back action', () => {
		const result = createPicker({ details: models[0].identifier, cacheWarm: true });
		const warning = result.popup.querySelector('.chat-model-picker-configuration-hint')?.textContent;
		element(result.popup, '[aria-label="Dismiss Hint"]').click();
		goBack(result.popup);
		assert.deepStrictEqual({
			warning, dismissed: result.hintDismissed, visible: result.picker.isVisible,
			details: !!result.popup.querySelector('.tabbed-action-list-details'), selections: result.selections,
		}, { warning: 'Changing options resets the prompt cache.', dismissed: true, visible: true, details: false, selections: [] });
	});

	for (const focusReadout of [false, true]) {
		test(`Back stays open when an unselected model's readout is hidden${focusReadout ? ' after keyboard entry' : ''}`, async () => {
			const { picker, popup, selections } = createPicker();
			const list = element(popup, '.monaco-list');
			if (focusReadout) {
				for (let i = 0; i < 2; i++) {
					list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
				}
				element(popup, '[aria-label^="Second Details"]').focus();
			}
			openDetails(popup, 'Second');
			element(popup, '[aria-label^="Second Details"]').style.visibility = 'hidden';
			const back = element(popup, '[role="button"][aria-label^="Back to Models"]');
			back.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
			back.click();
			await timeout(0);
			assert.deepStrictEqual({ visible: picker.isVisible, listFocused: document.activeElement === list, selections }, {
				visible: true, listFocused: true, selections: [],
			});
		});
	}

	test('the fixed details header combines icon-only Back, model name, and model actions', () => {
		const result = createPicker({ details: models[0].identifier });
		const header = element(result.popup, '.tabbed-action-list-details-header');
		const viewport = element(result.popup, '.tabbed-action-list-details-viewport');
		const back = element(header, '[role="button"][aria-label^="Back to Models"]');
		assert.deepStrictEqual({
			backText: back.textContent,
			backIcon: back.classList.contains('codicon-arrow-left'),
			iconAction: !!back.closest('.monaco-action-bar'),
			model: header.querySelector('.chat-model-card-name')?.textContent,
			pin: !!header.querySelector('[aria-label="Pin Model"]'),
			headerInViewport: viewport.contains(header),
			bodyHeadings: viewport.querySelectorAll('.chat-model-card-header').length,
		}, { backText: '', backIcon: true, iconAction: true, model: 'First', pin: true, headerInViewport: false, bodyHeadings: 0 });
	});

	for (const model of [models[0], models[1]]) {
		test(`${model.metadata.name} details omit redundant selection copy without selecting the model`, () => {
			const result = createPicker({ details: model.identifier });
			const card = element(result.popup, '.chat-model-card');
			assert.deepStrictEqual({
				currentModelCopy: card.textContent?.includes('Current model'),
				selectionHint: card.textContent?.includes('Changing options selects this model.'),
				groups: Array.from(card.querySelectorAll('[role="radiogroup"]'), group => group.getAttribute('aria-label')),
				selections: result.selections,
			}, { currentModelCopy: false, selectionHint: false, groups: ['Effort Level', 'Context'], selections: [] });
		});
	}

	test('Right Arrow opens a model\'s details on its configuration and Back returns to its row', async () => {
		const { picker, popup, selections } = createPicker();
		const list = element(popup, '.monaco-list');
		const detailsButton = element(popup, '[role="button"][aria-label^="First Details"]');
		const rowPopup = detailsButton.closest('.monaco-list-row')?.getAttribute('aria-haspopup');
		const right = new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true });
		list.dispatchEvent(right);
		const opened = {
			prevented: right.defaultPrevented,
			model: popup.querySelector('.tabbed-action-list-details .chat-model-card-name')?.textContent,
			focusedControl: document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label'),
		};
		goBack(popup);
		await timeout(0);
		assert.deepStrictEqual({
			hasPopup: { row: rowPopup, button: detailsButton.getAttribute('aria-haspopup') },
			opened,
			listFocused: document.activeElement === element(popup, '.monaco-list'),
			focusedRow: popup.querySelector('.monaco-list-row.focused .title')?.textContent,
			visible: picker.isVisible,
			selections,
		}, {
			hasPopup: { row: 'dialog', button: 'dialog' },
			opened: { prevented: true, model: 'First', focusedControl: 'Effort Level' },
			listFocused: true,
			focusedRow: 'First',
			visible: true,
			selections: [],
		});
	});

	for (const direct of [false, true]) {
		test(`hovering Back preserves focus after ${direct ? 'direct' : 'configuration readout'} details entry`, () => {
			const result = createPicker({ details: direct ? models[0].identifier : undefined });
			if (!direct) {
				openDetails(result.popup, 'First');
			}
			const page = element(result.popup, '.tabbed-action-list-details');
			const back = element(page, '[role="button"][aria-label^="Back to Models"]');
			back.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			back.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
			assert.deepStrictEqual({
				pageFocused: document.activeElement === page,
				focusedControl: document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label'),
				selections: result.selections,
			}, { pageFocused: direct, focusedControl: direct ? undefined : 'Effort Level', selections: [] });
		});
	}

	test('configuration stays visible beside a promotion without repeating the discount', () => {
		const base = model('Promo');
		const promotional = { ...base, metadata: { ...base.metadata, promo: { id: 'offer', discountPercent: 25, message: 'Temporary offer.' } } };
		const result = createPicker({ models: [promotional] });
		assert.deepStrictEqual({
			badge: result.popup.querySelector('.chat-model-picker-model .action-item-badge')?.textContent,
			summary: result.popup.querySelector('.chat-model-picker-model .action-label')?.textContent,
		}, { badge: '25% off', summary: 'Low · 32K' });
	});

	test('pinning and configuration refresh the page without moving focus into the hidden list', async () => {
		const result = createPicker();
		openDetails(result.popup, 'Second');
		const high = element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child');
		high.focus();
		high.click();
		await timeout(0);
		const settingFocused = document.activeElement?.getAttribute('role') === 'radio';
		const pin = element(result.popup, '.chat-model-card-header [aria-label="Pin Model"]');
		pin.focus();
		pin.click();
		await timeout(0);
		const pinFocused = document.activeElement?.getAttribute('aria-label');
		goBack(result.popup);
		await timeout(0);
		assert.deepStrictEqual({
			selections: result.selections, values: result.values.get(models[1].identifier), pins: result.pins,
			settingFocused, pinFocused, restoredFocus: document.activeElement?.getAttribute('aria-label'),
		}, {
			selections: [models[1].identifier], values: { effort: 'high' }, pins: [models[1].identifier],
			settingFocused: true, pinFocused: 'Unpin Model', restoredFocus: 'Second Details, High · 32K',
		});
	});

	test('leaving details prevents a late save from changing the selected model', async () => {
		const pending = new DeferredPromise<void>();
		const writes: string[] = [];
		const result = createPicker({
			access: {
				getModelConfiguration: () => ({}),
				getModelConfigurationActions: () => [],
				setModelConfiguration: async id => { writes.push(id); await pending.p; },
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		goBack(result.popup);
		result.picker.setSelectedModel(models[2].identifier);
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ writes, selections: result.selections, details: !!result.popup.querySelector('.tabbed-action-list-details') }, {
			writes: [models[1].identifier], selections: [], details: false,
		});
	});

	test('saves stay serialized across close and reopen', async () => {
		const pending = new DeferredPromise<void>();
		const writes: string[] = [];
		const result = createPicker({
			access: {
				getModelConfiguration: () => ({}),
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => {
					writes.push(String(values.effort));
					if (writes.length === 1) {
						await pending.p;
					}
				},
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		result.picker.hide();
		result.picker.show(result.anchor, result.context, models[1].identifier);
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		const before = [...writes];
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ before, writes, selections: result.selections }, {
			before: ['high'], writes: ['high', 'high'], selections: [models[1].identifier],
		});
	});

	test('live scoped values refresh Auto\'s Details and its readout', () => {
		const auto = model('auto');
		const result = createPicker({ models: [auto, ...models], details: auto.identifier });
		result.values.set(auto.identifier, { effort: 'high' });
		result.changed.fire([auto.identifier]);
		const tier = result.popup.querySelector('.tabbed-action-list-details [role="radio"][aria-checked="true"]')?.textContent;
		goBack(result.popup);
		assert.deepStrictEqual({
			tier,
			readout: element(result.popup, '[aria-label^="auto Details"]').textContent,
			visible: result.picker.isVisible, selections: result.selections,
		}, { tier: 'High', readout: 'High · 32K', visible: true, selections: [] });
	});

	test('cached details reread configuration and reset state after returning to the list', () => {
		const currentModel = models[0];
		const result = createPicker({ details: currentModel.identifier });
		const card = element(result.popup, '.chat-model-card');
		goBack(result.popup);

		const reopen = (configuration: IStringDictionary<unknown>) => {
			result.values.set(currentModel.identifier, configuration);
			result.changed.fire([currentModel.identifier]);
			const row = Array.from(result.popup.querySelectorAll('.chat-model-picker-model')).find(row => row.querySelector('.title')?.textContent === currentModel.metadata.name)!;
			const summary = row.querySelector('.action-label')?.textContent;
			openDetails(result.popup, currentModel.metadata.name);
			const state = {
				sameCard: element(result.popup, '.chat-model-card') === card,
				summary,
				selected: Array.from(card.querySelectorAll('[role="radio"][aria-checked="true"]'), option => option.textContent),
				reset: !!result.popup.querySelector('[aria-label="Reset to Default"]'),
			};
			goBack(result.popup);
			return state;
		};

		assert.deepStrictEqual({
			configured: reopen({ effort: 'high', context: 64000 }),
			defaults: reopen({}),
			selections: result.selections,
		}, {
			configured: { sameCard: true, summary: 'High · 64K', selected: ['High', '64K'], reset: true },
			defaults: { sameCard: true, summary: 'Low · 32K', selected: ['Low', '32K'], reset: false },
			selections: [],
		});
	});

	test('cached details reread scoped schema defaults before reopening', () => {
		const currentModel = models[0];
		const providerSchema = currentModel.metadata.configurationSchema!;
		let schema = providerSchema;
		const changed = disposables.add(new Emitter<readonly string[]>());
		const result = createPicker({
			details: currentModel.identifier,
			access: {
				getModelConfiguration: () => undefined,
				getModelConfigurationSchema: () => schema,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async () => { },
				onDidChange: changed.event,
			},
		});
		goBack(result.popup);
		schema = {
			properties: {
				effort: { ...providerSchema.properties!.effort, default: 'high' },
				context: { ...providerSchema.properties!.context, default: 64000 },
			},
		};
		changed.fire([currentModel.identifier]);
		openDetails(result.popup, currentModel.metadata.name);
		assert.deepStrictEqual({
			selected: Array.from(result.popup.querySelectorAll('.chat-model-card [role="radio"][aria-checked="true"]'), option => option.textContent),
			reset: !!result.popup.querySelector('[aria-label="Reset to Default"]'),
			providerDefaults: [providerSchema.properties!.effort.default, providerSchema.properties!.context.default],
			selections: result.selections,
		}, { selected: ['High', '64K'], reset: false, providerDefaults: ['low', 32000], selections: [] });
	});

	test('removing the inspected model returns to the remaining list', () => {
		const result = createPicker({ details: models[1].identifier });
		result.picker.refresh([models[0]]);
		assert.deepStrictEqual({
			visible: result.picker.isVisible, details: !!result.popup.querySelector('.tabbed-action-list-details'), selections: result.selections,
		}, { visible: true, details: false, selections: [] });
	});

	test('removing a speed variant updates the mounted page instead of retaining an unavailable choice', () => {
		const standard = model('test-model');
		const fast = model('test-model-fast');
		const result = createPicker({ models: [standard, fast], details: fast.identifier });
		const card = element(result.popup, '.chat-model-card');
		const before = card.querySelectorAll('[aria-label="Speed"]').length;
		result.picker.refresh([fast]);
		assert.deepStrictEqual({
			before,
			sameCard: result.popup.querySelector('.chat-model-card') === card,
			speed: card.querySelectorAll('[aria-label="Speed"]').length,
			name: result.popup.querySelector('.chat-model-card-name')?.textContent,
		}, { before: 1, sameCard: true, speed: 0, name: fast.metadata.name });
	});

	test('pending writes retain their originating scope when the picker is reopened for another scope', async () => {
		const pending = new DeferredPromise<void>();
		const firstValues: IStringDictionary<unknown> = {};
		const secondValues: IStringDictionary<unknown> = {};
		const result = createPicker({
			access: {
				getModelConfiguration: () => firstValues,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => {
					await pending.p;
					Object.assign(firstValues, values);
				},
			}
		});
		openDetails(result.popup, 'Second');
		element(result.popup, '.chat-model-card [role="radiogroup"] [role="radio"]:last-child').click();
		await timeout(0);
		result.picker.hide();
		result.picker.show(result.anchor, {
			...result.context,
			configurationAccess: {
				getModelConfiguration: () => secondValues,
				getModelConfigurationActions: () => [],
				setModelConfiguration: async (_id, values) => { Object.assign(secondValues, values); },
			},
		}, models[1].identifier);
		element(result.popup, '.chat-model-card [aria-label="Context"] [role="radio"]:last-child').click();
		await timeout(0);
		const before = { first: { ...firstValues }, second: { ...secondValues } };
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({ before, firstValues, secondValues, selections: result.selections }, {
			before: { first: {}, second: { context: 64000 } },
			firstValues: { effort: 'high' }, secondValues: { context: 64000 }, selections: [models[1].identifier],
		});
	});
});
