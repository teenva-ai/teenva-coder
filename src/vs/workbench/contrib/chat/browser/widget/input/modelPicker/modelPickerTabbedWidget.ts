/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { status } from '../../../../../../../base/browser/ui/aria/aria.js';
import { SelectBox } from '../../../../../../../base/browser/ui/selectBox/selectBox.js';
import type { IModelPickerOpenOptions } from './modelPickerWidget.js';
import { ActionBar } from '../../../../../../../base/browser/ui/actionbar/actionbar.js';
import { IAction, toAction } from '../../../../../../../base/common/actions.js';
import { IStringDictionary } from '../../../../../../../base/common/collections.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { isThenable } from '../../../../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { AnchorPosition } from '../../../../../../../base/common/layout.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { localize } from '../../../../../../../nls.js';
import { ActionListItemKind, IActionListHeaderLink, IActionListItem } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetDropdownAction, withActionWidgetDropdownMotion } from '../../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { ITabBarAction, ITabDescriptor, TabbedActionListWidget } from '../../../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { IManagedSettingsService } from '../../../../../../../platform/policy/common/copilotManagedSettings.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IContextViewService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { Link } from '../../../../../../../platform/opener/browser/link.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { StateType } from '../../../../../../../platform/update/common/update.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../../../common/editor.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, IModelControlEntry, isUserProvidedModel } from '../../../../common/languageModels.js';
import { ChatConfiguration } from '../../../../common/constants.js';
import { getModelConfigDescription, getModelConfigSummary, IModelConfigurationAccess, MODEL_CONFIG_GROUP_EFFORT, ModelConfigChangeListener } from './modelPickerModelConfig.js';
import { IModelCardOptions, IPricingDisclosure, ModelCard } from './modelPickerCard.js';
import { getPreferredSpeedVariant, IModelSpeedVariants } from './modelPickerVariants.js';
import { getModelBadge, getOrganizationDefaultDescription, getOrganizationDefaultModel, IOrganizationDefaultModel, organizationDefaultLabel } from './modelPickerBadges.js';
import { buildModelToProviderGroupMap, createModelAction, createUnavailableModelItem, getUnavailableReason, IModelPickerOrganizationSupport, IProviderGroupInfo, requiresNewerVSCode } from './modelPickerItemPrimitives.js';
import { getModelPickerAccessibilityProvider, getModelPickerControlModels } from './modelPickerItems.js';
import { compareModelNames } from './modelPickerLineage.js';
import { isAutoModel, isModelComparisonSupported } from './modelPickerPresentation.js';
import { buildModelPickerDestinations, buildModelPickerSections, getModelProviderLabel, hasPromotedModels, IModelPickerDestination, IModelPickerProviderPlaceholder, IModelPickerSections, IModelPickerUnavailableEntry, MODEL_PICKER_BUILT_IN_DESTINATION } from './modelPickerTabs.js';
import { ModelPickerWelcome } from './modelPickerWelcome.js';
import { IAgentModelPreferences, resolveAgentModelPreferences } from '../../../../common/promptSyntax/languageProviders/promptModelResolver.js';
import { createMessageBanner } from './modelPickerHover.js';
import { IModelPickerComparison, ModelComparisonAvailableContext, ModelComparisonPickerFocusedContext } from './modelPickerComparison.js';

/** The collapsible section holding models that are neither pinned, recommended nor recent. */
const OTHER_MODELS_SECTION = 'other';
const PICKER_WIDTH = 320;
const COMPARISON_PICKER_WIDTH = 420;
const PRICING_EXPANDED_STORAGE_KEY = 'chat.modelPicker.pricingExpanded';
const OTHER_MODELS_EXPANDED_STORAGE_KEY = 'chat.modelPicker.otherModelsExpanded';
const MODEL_DETAILS_ACTION_ID = 'chat.modelPicker.details';

function isComparisonConfigurationValue(value: unknown): value is string | number | boolean | null {
	return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** Everything the picker needs for one showing, gathered by the owning widget. */
export interface ITabbedModelPickerContext {
	readonly agentModelPreferences?: IAgentModelPreferences;
	readonly comparison?: IModelPickerComparison;
	readonly models: readonly ILanguageModelChatMetadataAndIdentifier[];
	/** Models from every harness that can participate in a comparison. */
	readonly comparisonModels?: readonly ILanguageModelChatMetadataAndIdentifier[];
	readonly selectedModelId: string | undefined;
	readonly pinnedModelIds: readonly string[];
	readonly controlModels: IStringDictionary<IModelControlEntry>;
	readonly configurationAccess: IModelConfigurationAccess;
	/** Whether the account is billed by credits, which is when cost numbers are shown. */
	readonly isUBB: boolean;
	readonly showManageModels: boolean;
	/** When set, the Add Models action is shown disabled with this reason as its tooltip. */
	readonly manageModelsDisabledReason?: string;
	/**
	 * What it takes to unlock a curated model the user cannot select yet, used to
	 * offer the upgrade, admin or update path instead of simply omitting the model.
	 */
	readonly unavailableContext: {
		readonly show: boolean;
		readonly currentVSCodeVersion: string;
		readonly manageSettingsUrl: string | undefined;
		/** When set, "Contact Admin" opens the organization's help page instead of GitHub's settings. */
		readonly organizationSupport?: IModelPickerOrganizationSupport;
		readonly updateStateType: StateType;
	};
	/** Reports a click on an upgrade or contact-admin link in an unavailable model row. */
	readonly onUnavailableLinkClick: (uri: URI) => void;
	/** Providers the user can add models from but has none from yet, e.g. one that needs signing in. */
	readonly providerPlaceholders: readonly IModelPickerProviderPlaceholder[];
	readonly onSelect: (model: ILanguageModelChatMetadataAndIdentifier) => void;
	readonly onTogglePin: ((modelIdentifier: string, pinned: boolean) => void) | undefined;
	readonly onManageModels: () => void;
	readonly onDidToggleOtherModels: (collapsed: boolean) => void;
	/** Reports that the user opened search or typed a search query. */
	readonly onDidSearch: () => void;
	/** Reports a configuration change made from a model's details. */
	readonly onConfigurationChanged: (model: ILanguageModelChatMetadataAndIdentifier, ...change: Parameters<ModelConfigChangeListener>) => void;
	/** Warning banner shown when switching options mid-session would reset the prompt cache. */
	readonly cacheBreakHint: { readonly text: string; readonly link: IActionListHeaderLink | undefined; readonly dismiss: () => void } | undefined;
	readonly configurationCacheBreakHint?: ITabbedModelPickerContext['cacheBreakHint'];
}

/** Why the picker closed, so its owner can choose where focus goes next. */
export interface ITabbedModelPickerHideEvent {
	/** The picker closed because a guided selection was completed, so the user is ready to write the prompt. */
	readonly finishedComparison: boolean;
}

/** Values derived from one picker context, which every row of a list would otherwise derive again. */
interface IPickerContextDerivations {
	autoModel?: { readonly model: ILanguageModelChatMetadataAndIdentifier | undefined };
	organizationDefault?: { readonly value: IOrganizationDefaultModel | undefined };
	modelToProviderGroup?: Map<string, IProviderGroupInfo>;
}

/** A provider-tabbed picker with Auto leading the Copilot tab and a drill-in configuration page. */
export class TabbedModelPicker extends Disposable {

	private readonly _onDidHide = this._register(new Emitter<ITabbedModelPickerHideEvent>());
	readonly onDidHide = this._onDidHide.event;

	private readonly _widget: TabbedActionListWidget;
	private readonly _cards = this._register(new DisposableMap<string, ModelCard>());
	private readonly _configurationListener = this._register(new MutableDisposable());
	private _detailsModelId: string | undefined;
	private _detailsCard: ModelCard | undefined;
	private readonly _onDidChangePricingDisclosure = this._register(new Emitter<void>());
	/** Shared by every card, and remembered, so the breakdown is opened once rather than per model. */
	private readonly _pricingDisclosure: IPricingDisclosure = {
		isExpanded: () => this._storageService.getBoolean(PRICING_EXPANDED_STORAGE_KEY, StorageScope.APPLICATION, false),
		setExpanded: expanded => {
			this._storageService.store(PRICING_EXPANDED_STORAGE_KEY, expanded, StorageScope.APPLICATION, StorageTarget.USER);
			this._onDidChangePricingDisclosure.fire();
		},
		onDidChange: this._onDidChangePricingDisclosure.event,
	};

	private _context: ITabbedModelPickerContext | undefined;
	private _anchor: HTMLElement | undefined;
	private _contextViewLayer: number | undefined;
	private _activeDestination: string | undefined;
	private _searchVisible = false;
	private _filterValue = '';
	/** Set while Done closes the picker, so the hide is reported as a completed guided selection. */
	private _finishingComparison = false;
	/**
	 * Whether Other Models was expanded when the popup opened. The popup's height is
	 * measured from it, so toggling the section while open doesn't resize the popup.
	 */
	private _otherModelsExpandedOnOpen = false;
	private readonly _speedVariants = new Map<string, IModelSpeedVariants>();
	private readonly _preferredSpeedVariants = new Map<string, string>();
	private _selectionVersion = 0;
	private _models: readonly ILanguageModelChatMetadataAndIdentifier[] = [];
	private _comparisonModels: readonly ILanguageModelChatMetadataAndIdentifier[] | undefined;
	/** Per context, replaced when the configuration some of them read changes. */
	private _derivations = new WeakMap<ITabbedModelPickerContext, IPickerContextDerivations>();

	get isVisible(): boolean {
		return this._widget.isVisible;
	}

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatEntitlementService private readonly _entitlementService: IChatEntitlementService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IStorageService private readonly _storageService: IStorageService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextViewService private readonly _contextViewService: IContextViewService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IEditorService private readonly _editorService: IEditorService,
		@IManagedSettingsService private readonly _managedSettingsService: IManagedSettingsService,
	) {
		super();
		this._widget = this._register(instantiationService.createInstance(TabbedActionListWidget));
		this._register(this._widget.onDidChangeTab(id => { this._activeDestination = id; }));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.DefaultModel)) {
				// The organization default is read from the default model's policy.
				this._derivations = new WeakMap();
				this.refresh();
			}
		}));
		this._register(this._managedSettingsService.onDidChangeManagedSettings(() => {
			// Unless enforced, the organization default is read from managed settings, without a policy change.
			this._derivations = new WeakMap();
			this.refresh();
		}));
		this._register(this._entitlementService.onDidChangeEntitlement(() => {
			if (!this.isVisible || !this._context) {
				return;
			}
			this._context = this._refreshContextForModels({
				...this._context,
				comparisonModels: this._comparisonModels,
			}, this._models);
			if (this._context.selectedModelId && !this._context.models.some(model => model.identifier === this._context?.selectedModelId)) {
				const fallback = this._autoModel(this._context) ?? this._fallbackModel(this._context);
				if (fallback) {
					this._applyModelSelection(fallback, this._context, false);
				}
			}
			this.refresh();
		}));
		this._register(this._widget.onDidHide(() => {
			const finishedComparison = this._finishingComparison;
			this._finishingComparison = false;
			this._context?.comparison?.cancel();
			// Search is a transient view. Left on, it would also size the next popup from
			// its flattened cross-provider list.
			this._searchVisible = false;
			this._filterValue = '';
			this._selectionVersion++;
			this._detailsModelId = undefined;
			this._detailsCard = undefined;
			this._configurationListener.clear();
			this._cards.clearAndDisposeAll();
			this._onDidHide.fire({ finishedComparison });
		}));
	}

	hide(): void {
		this._widget.hide();
	}

	override dispose(): void {
		// Close an open popup while its hide listeners are still registered, so
		// callers observe every open ending.
		this.hide();
		super.dispose();
	}

	/** Updates an open picker: opens search with an initial query and focused row. */
	openWithFilter(options: IModelPickerOpenOptions): void {
		if (options.startComparison) {
			const comparison = this._context?.comparison;
			if (comparison?.available.get()) {
				this._selectionVersion++;
				if (!comparison.state.get()) {
					comparison.start();
				}
				this._searchVisible = false;
				this._showCurrent();
			}
			return;
		}
		this._searchVisible = true;
		this._showCurrent(options.initialFilterValue, options.initialFocusItemId);
	}

	show(anchor: HTMLElement, context: ITabbedModelPickerContext, detailsModelId?: string, focusConfiguration = false, contextViewLayer?: number, options?: IModelPickerOpenOptions): void {
		if (!this._widget.isVisible) {
			this._activeDestination = undefined;
			this._otherModelsExpandedOnOpen = this._isOtherModelsExpanded();
			if (context.comparison?.available.get() && (context.comparison.summary.get() || options?.startComparison)) {
				context.comparison.start();
			}
		}
		this._anchor = anchor;
		this._selectionVersion++;
		this._models = context.models;
		this._comparisonModels = context.comparisonModels;
		const pickerContext = { ...context };
		this._context = pickerContext;
		this._configurationListener.value = context.configurationAccess.onDidChange?.(() => this.refresh());
		this._contextViewLayer = contextViewLayer;
		const requestedModel = pickerContext.models.find(model => model.identifier === detailsModelId);
		if (options?.initialFilterValue !== undefined) {
			this._searchVisible = true;
		}
		this._showCurrent(options?.initialFilterValue, options?.initialFocusItemId);
		const detailsModel = requestedModel;
		if (detailsModel) {
			this._showModelDetails(detailsModel, focusConfiguration);
		}
	}

	setSelectedModel(modelId: string | undefined): void {
		if (this._context && this._context.selectedModelId !== modelId) {
			this._selectionVersion++;
			this._context = { ...this._context, selectedModelId: modelId };
			this.refresh();
		}
	}

	refresh(
		models?: readonly ILanguageModelChatMetadataAndIdentifier[],
		comparisonModels?: readonly ILanguageModelChatMetadataAndIdentifier[],
	): void {
		if (!this.isVisible || !this._context) {
			return;
		}
		if (models) {
			this._models = models;
			if (comparisonModels !== undefined) {
				this._comparisonModels = comparisonModels;
			}
			this._context = this._refreshContextForModels({
				...this._context,
				...(comparisonModels !== undefined ? { comparisonModels } : {}),
			}, this._models);
		}
		const context = this._getActiveContext(this._context);
		const destinations = this._buildDestinations(context);
		if (!destinations.length) {
			this.hide();
			return;
		}
		if (models) {
			this._speedVariants.clear();
			for (const destination of destinations) {
				this._buildSections(destination, context);
			}
		}
		const model = context.models.find(model => model.identifier === this._detailsModelId);
		if (this._detailsModelId && !model) {
			this._widget.refreshActiveList();
			this._widget.hideDetails();
			return;
		} else if (model) {
			this._getModelCard(model, context).refresh();
		}
		// While models are chosen to compare, the popup keeps its size and its rows update in place,
		// e.g. when a model's effort changes: measuring the list again would resize the popup, which
		// can push it beside its anchor.
		this._widget.refreshActiveList(this._context.comparison?.state.get() ? { preserveScrollPosition: true, preserveSize: true } : undefined);
	}

	private _getActiveContext(context: ITabbedModelPickerContext): ITabbedModelPickerContext {
		return context.comparison?.state.get() && context.comparisonModels
			? this._refreshContextForModels(context, context.comparisonModels)
			: context;
	}

	private _refreshContextForModels(context: ITabbedModelPickerContext, models: readonly ILanguageModelChatMetadataAndIdentifier[]): ITabbedModelPickerContext {
		const controlModels = getModelPickerControlModels(
			this._languageModelsService.getModelsControlManifest(),
			this._entitlementService.entitlement,
			models,
		);
		return { ...context, models, controlModels };
	}

	private _showCurrent(initialFilterValue?: string, initialFocusItemId?: string): void {
		const baseContext = this._context;
		const anchor = this._anchor;
		if (!baseContext || !anchor) {
			return;
		}
		const context = this._getActiveContext(baseContext);
		this._filterValue = this._searchVisible ? initialFilterValue ?? '' : '';

		this._speedVariants.clear();
		this._detailsModelId = undefined;
		this._detailsCard = undefined;
		this._cards.clearAndDisposeAll();
		const comparison = context.comparison?.available.get() ? context.comparison : undefined;
		const step = comparison?.state.get();
		const destinations = this._buildDestinations(context);
		if (!destinations.length) {
			return;
		}
		if (!this._activeDestination || !destinations.some(destination => destination.id === this._activeDestination)) {
			this._activeDestination = this._destinationForSelectedModel(destinations, context) ?? destinations[0].id;
		}

		this._widget.show<IActionWidgetDropdownAction>({
			user: 'ChatTabbedModelPicker',
			anchor,
			tabs: destinations.map((destination): ITabDescriptor => ({
				id: destination.id,
				label: destination.label,
				icon: destination.icon,
				tooltip: destination.label,
			})),
			initialTab: this._activeDestination,
			// The built-in provider fixes the popup's height, unless all it lists is what an
			// upgrade would unlock, which is too short to hold another provider's models.
			sizingTab: this._hasBuiltInChoices(context) ? MODEL_PICKER_BUILT_IN_DESTINATION : undefined,
			sizingKey: step ? 'comparison' : 'single',
			contextViewLayer: this._contextViewLayer,
			tabBarActions: this._buildTabBarActions(context),
			tabBarClassName: 'chat-model-picker-tabbar',
			widgetClassNames: () => [
				'chat-model-picker-widget',
				...(step ? ['model-picker-comparison'] : []),
				...(this._searchVisible ? ['search-mode'] : []),
			],
			renderWidget: comparison ? widget => {
				const context = this._contextKeyService.createScoped(widget);
				ModelComparisonAvailableContext.bindTo(context).set(true);
				ModelComparisonPickerFocusedContext.bindTo(context).set(true);
				return context;
			} : undefined,
			tabLabels: 'active',
			overflowLabel: localize('chat.modelPicker.moreProviders', "More Providers"),
			filterInTabBar: true,
			width: step ? COMPARISON_PICKER_WIDTH : PICKER_WIDTH,
			createActionList: (activeTab, forSizing) => {
				const current = forSizing ? this._context ?? baseContext : this._getActiveContext(this._context ?? baseContext);
				const currentDestinations = this._buildDestinations(current);
				const destination = currentDestinations.find(candidate => candidate.id === activeTab) ?? currentDestinations[0];
				const sections = this._buildSections(destination, current);
				// Search spans every destination at once, so each model names its provider.
				const searching = this._searchVisible && !forSizing;
				const items = searching
					? currentDestinations.flatMap(candidate => this._buildSearchItems(candidate, candidate === destination ? sections : this._buildSections(candidate, current), current))
					: this._buildItems(destination, sections, current);
				const hint = step ? { text: step.description, link: undefined, dismiss: undefined } : current.cacheBreakHint ?? current.configurationCacheBreakHint;
				const baseListOptions = withActionWidgetDropdownMotion({
					className: 'chat-model-picker-dropdown chat-model-picker-tabbed',
					stopToolbarPointerPropagation: true,
					tabThroughItemActions: true,
					detailItemHeight: 64,
					showFilter: searching,
					filterPlaceholder: localize('chat.modelPicker.search', "Search models"),
					focusFilterOnOpen: searching,
					initialFilterValue,
					initialFocusItemId,
					filterAsCombobox: true,
					onType: text => {
						this._searchVisible = true;
						current.onDidSearch();
						this._showCurrent(text);
					},
					onDidChangeFilter: text => {
						this._filterValue = text;
						current.onDidSearch();
					},
					headerText: hint?.text,
					headerIcon: hint ? Codicon.info : undefined,
					headerLink: hint?.link,
					headerDismiss: hint?.dismiss,
					// A tab with nothing promoted would open on an empty list, so leave it expanded.
					collapsedByDefault: hasPromotedModels(sections) && !(forSizing ? this._otherModelsExpandedOnOpen : this._isOtherModelsExpanded()) ? new Set([OTHER_MODELS_SECTION]) : undefined,
					onDidToggleSection: (section, collapsed) => {
						if (section === OTHER_MODELS_SECTION) {
							this._storageService.store(OTHER_MODELS_EXPANDED_STORAGE_KEY, !collapsed, StorageScope.APPLICATION, StorageTarget.USER);
							current.onDidToggleOtherModels(collapsed);
						}
					},
					linkHandler: uri => current.onUnavailableLinkClick(uri),
					maxWidth: step ? COMPARISON_PICKER_WIDTH : PICKER_WIDTH,
					hideDefaultKeybindingTooltip: true,
					reserveSubmenuSpace: false,
				});
				// Above the input like the other input pickers, unless the input sits too close to
				// the top for it, e.g. inline chat at the top of an editor.
				const listOptions = anchor.closest('.monaco-dialog-box')
					? { ...baseListOptions, anchorPosition: AnchorPosition.BELOW }
					: { ...baseListOptions, preferredAnchorPosition: AnchorPosition.ABOVE };
				return {
					items: step ? items.filter(item => !item.item || !current.models.some(model => model.identifier === item.item?.id && !isModelComparisonSupported(model))) : items,
					listOptions,
				};
			},
			renderFooter: baseContext.agentModelPreferences?.required || (comparison && (step || comparison.showPickerHint?.get())) ? container => {
				const store = new DisposableStore();
				if (baseContext.agentModelPreferences?.required) {
					const notice = dom.append(container, dom.$('.chat-model-picker-agent-notice'));
					const source = baseContext.agentModelPreferences.source;
					if (source) {
						store.add(this.instantiationService.createInstance(Link, notice, {
							label: localize('chat.modelPicker.agentModelsSource', "Models defined by {0}", source.name),
							href: source.uri.toString(),
						}, {
							opener: () => {
								this._widget.hide();
								this._editorService.openEditor({ resource: source.uri, options: { override: DEFAULT_EDITOR_ASSOCIATION.id } }).catch(onUnexpectedError);
							},
						}));
					} else {
						notice.textContent = localize('chat.modelPicker.agentModels', "Models defined by the current agent");
					}
				}
				if (comparison && (step || comparison.showPickerHint?.get())) {
					const footer = dom.append(container, dom.$('div'));
					store.add(step ? this._renderComparisonFooter(footer, comparison) : this._renderStartComparisonFooter(footer, comparison));
				}
				return store;
			} : undefined,
			renderEmpty: (container, activeTab) => {
				const destination = destinations.find(candidate => candidate.id === activeTab);
				if (!destination?.placeholders.length) {
					return undefined;
				}
				const welcome = new ModelPickerWelcome(destination);
				container.appendChild(welcome.element);
				return welcome;
			},
			openItemDetails: item => this._openItemDetails(item),
			delegate: {
				onSelect: action => {
					const result = action.run();
					const selectionVersion = this._selectionVersion;
					const accept = () => {
						if (!step && !this._widget.isShowingDetails && selectionVersion === this._selectionVersion) {
							this._widget.hide();
						}
					};
					if (isThenable(result)) {
						result.then(accept, onUnexpectedError);
					} else {
						accept();
					}
				},
				onHide: () => { },
			},
			accessibilityProvider: getModelPickerAccessibilityProvider(this._searchVisible, step?.multiple ?? false),
		});
		if (this._context?.selectedModelId) {
			this._rememberSpeedVariant(this._context.selectedModelId);
		}
	}

	private _isOtherModelsExpanded(): boolean {
		return this._storageService.getBoolean(OTHER_MODELS_EXPANDED_STORAGE_KEY, StorageScope.APPLICATION, false);
	}

	private _buildDestinations(context: ITabbedModelPickerContext): IModelPickerDestination[] {
		const autoModel = this._autoModel(context);
		const destinations = buildModelPickerDestinations(context.models, this._languageModelsService, context.providerPlaceholders, model => model === autoModel, this._hasBuiltInUpsells(context));
		return destinations;
	}

	/**
	 * Whether a Free or Student plan has curated models to offer as an upgrade. Those
	 * plans can never select them, so they are shown even while Copilot lists nothing
	 * selectable here, rather than the Copilot tab disappearing behind added providers.
	 */
	private _hasBuiltInUpsells(context: ITabbedModelPickerContext): boolean {
		const entitlement = this._entitlementService.entitlement;
		return (entitlement === ChatEntitlement.Free || entitlement === ChatEntitlement.EDU)
			&& this._buildSections({ id: MODEL_PICKER_BUILT_IN_DESTINATION, models: [] }, context).unavailable.length > 0;
	}

	/** Whether Copilot offers anything selectable, as opposed to only models to unlock. */
	private _hasBuiltInChoices(context: ITabbedModelPickerContext): boolean {
		return !!(this._autoModel(context) || this._fallbackModel(context));
	}

	private _autoModel(context: ITabbedModelPickerContext): ILanguageModelChatMetadataAndIdentifier | undefined {
		const derived = this._derived(context);
		derived.autoModel ??= {
			model: context.models.find(model => isAutoModel(model) && !isUserProvidedModel(model, this._languageModelsService) && !requiresNewerVSCode(model, context.controlModels, context.unavailableContext.currentVSCodeVersion)),
		};
		return derived.autoModel.model;
	}

	private _rememberSpeedVariant(modelIdentifier: string): void {
		const pair = this._speedVariants.get(modelIdentifier);
		if (pair) {
			this._preferredSpeedVariants.set(pair.standard.identifier, modelIdentifier);
		}
	}

	private _pinnedVariantIds(modelIdentifier: string, context: ITabbedModelPickerContext): string[] {
		const pair = this._speedVariants.get(modelIdentifier);
		return context.pinnedModelIds.filter(id => id === modelIdentifier || id === pair?.standard.identifier || id === pair?.fast.identifier);
	}

	private _destinationForSelectedModel(destinations: readonly IModelPickerDestination[], context: ITabbedModelPickerContext): string | undefined {
		if (context.selectedModelId === this._autoModel(context)?.identifier) {
			return MODEL_PICKER_BUILT_IN_DESTINATION;
		}
		return destinations.find(destination => destination.models.some(model => model.identifier === context.selectedModelId))?.id;
	}

	private _buildSections(destination: Pick<IModelPickerDestination, 'id' | 'models'>, context: ITabbedModelPickerContext): IModelPickerSections {
		const isBuiltIn = destination.id === MODEL_PICKER_BUILT_IN_DESTINATION;
		const sections = buildModelPickerSections({
			models: destination.models,
			selectedModelId: context.selectedModelId,
			organizationDefaultModelId: this._getOrganizationDefaultModel(context)?.model.identifier,
			pinnedModelIds: context.pinnedModelIds,
			controlModels: isBuiltIn ? context.controlModels : {},
			preferredSpeedVariants: this._preferredSpeedVariants,
			// Only the built-in provider curates a shortlist. A provider the user added
			// gets a tab of its own, which is already the whole of what it offers. An agent
			// that requires models has already narrowed the list to the ones it allows,
			// so none of them is folded away.
			showSuggested: isBuiltIn && !context.agentModelPreferences?.required,
			// Only the built-in provider has a curated catalogue to compare against.
			showUnavailable: isBuiltIn && context.unavailableContext.show,
			currentVSCodeVersion: context.unavailableContext.currentVSCodeVersion,
			isUBB: context.isUBB,
		});
		for (const [id, pair] of sections.speedVariants) {
			this._speedVariants.set(id, pair);
		}
		return sections;
	}

	private _getOrganizationDefaultModel(context: ITabbedModelPickerContext): IOrganizationDefaultModel | undefined {
		const derived = this._derived(context);
		derived.organizationDefault ??= { value: getOrganizationDefaultModel(this._configurationService, this._managedSettingsService.getManagedSettings(), context.models) };
		return derived.organizationDefault.value;
	}

	/** Each model's provider, so search results can name it without rebuilding the map for every row. */
	private _modelToProviderGroup(context: ITabbedModelPickerContext): Map<string, IProviderGroupInfo> {
		const derived = this._derived(context);
		derived.modelToProviderGroup ??= buildModelToProviderGroupMap(this._languageModelsService);
		return derived.modelToProviderGroup;
	}

	private _derived(context: ITabbedModelPickerContext): IPickerContextDerivations {
		let derived = this._derivations.get(context);
		if (!derived) {
			derived = {};
			this._derivations.set(context, derived);
		}
		return derived;
	}

	private _getOrganizationDefaultForModel(model: ILanguageModelChatMetadataAndIdentifier, context: ITabbedModelPickerContext): IOrganizationDefaultModel | undefined {
		const organizationDefault = this._getOrganizationDefaultModel(context);
		const defaultModel = organizationDefault?.model;
		const variants = this._speedVariants.get(model.identifier);
		return defaultModel && (defaultModel.identifier === model.identifier
			|| defaultModel.identifier === variants?.standard.identifier
			|| defaultModel.identifier === variants?.fast.identifier) ? organizationDefault : undefined;
	}

	private _buildTabBarActions(context: ITabbedModelPickerContext): ITabBarAction[] {
		const actions: ITabBarAction[] = [];
		const comparison = context.comparison;
		if (comparison?.available.get()) {
			const label = this._labelWithKeybinding(comparison.label, comparison.startCommandId);
			const description = comparison.description?.get();
			// Grouped with Search at the end of the tab bar, away from the provider tabs.
			actions.push({
				id: 'comparison',
				icon: Codicon.compare,
				tooltip: description ? localize('comparisonTooltip', "{0}\n\n{1}", label, description) : label,
				alignEnd: true,
				useManagedHover: true,
				checked: !!comparison.state.get(),
				preserveFocus: true,
				render: !comparison.state.get() && !comparison.summary.get() && comparison.renderToggle
					? button => comparison.renderToggle!(button)
					: undefined,
				run: () => {
					// Starting or leaving a comparison supersedes a pending selection.
					this._selectionVersion++;
					if (comparison.state.get()) {
						comparison.cancel();
					} else {
						comparison.start();
					}
					this._showCurrent(this._filterValue);
				},
			});
		}
		// Hidden while searching, when the filter takes the tab strip's place.
		if (context.showManageModels && !this._searchVisible && !comparison?.state.get()) {
			actions.push({
				id: 'addProvider',
				icon: Codicon.add,
				tooltip: localize('chat.modelPicker.addProvider', "Add Models..."),
				disabledReason: context.manageModelsDisabledReason,
				run: () => {
					this._widget.hide();
					context.onManageModels();
				},
			});
		}
		// With no models there is nothing to search, only the reason shown in their place.
		if (context.models.length) {
			actions.push({
				id: 'search',
				icon: Codicon.search,
				tooltip: localize('chat.modelPicker.searchToggle', "Search Models"),
				alignEnd: true,
				checked: this._searchVisible,
				run: () => {
					this._searchVisible = !this._searchVisible;
					if (this._searchVisible) {
						context.onDidSearch();
					}
					this._showCurrent();
				},
			});
		}
		return actions;
	}

	private _labelWithKeybinding(label: string, commandId: string | undefined, context?: IContextKeyService): string {
		const keybinding = commandId ? this._keybindingService.lookupKeybinding(commandId, context)?.getLabel() : undefined;
		return keybinding ? localize('modelPicker.comparison.withKeybinding', "{0} ({1})", label, keybinding) : label;
	}

	private _renderStartComparisonFooter(container: HTMLElement, comparison: IModelPickerComparison): DisposableStore {
		const store = new DisposableStore();
		const label = localize('modelPicker.comparison.start', "Send Query to Multiple Models");
		const context = store.add(this._contextKeyService.createScoped(container));
		ModelComparisonAvailableContext.bindTo(context).set(true);
		ModelComparisonPickerFocusedContext.bindTo(context).set(true);
		const hint = this._labelWithKeybinding(label, comparison.startCommandId, context);
		const button = store.add(new Button(container, { ...defaultButtonStyles, secondary: true, ariaLabel: hint }));
		button.label = hint;
		store.add(button.onDidClick(() => {
			this._selectionVersion++;
			comparison.start();
			this._searchVisible = false;
			this._showCurrent();
			status(comparison.state.get()!.title);
		}));
		return store;
	}

	private _renderComparisonFooter(container: HTMLElement, comparison: IModelPickerComparison): DisposableStore {
		const store = new DisposableStore();
		const step = comparison.state.get()!;
		container.classList.add('model-picker-comparison-footer');
		if (step.count) {
			const count = step.count;
			const row = dom.append(container, dom.$('.model-picker-comparison-count'));
			dom.append(row, dom.$('span')).textContent = count.label;
			const select = store.add(new SelectBox(
				Array.from({ length: count.max - count.min + 1 }, (_, index) => ({ text: String(index + count.min) })),
				count.value - count.min, this._contextViewService, defaultSelectBoxStyles,
				{ ariaLabel: count.label, contextViewLayer: (this._contextViewLayer ?? 0) + 1 },
			));
			select.render(row);
			store.add(select.onDidSelect(event => comparison.setCount(event.index + count.min)));
		}
		const actions = dom.append(container, dom.$('.model-picker-comparison-actions'));
		const showStep = (move: () => void) => {
			move();
			this._searchVisible = false;
			this._showCurrent();
			status(comparison.state.get()!.title);
		};
		const leading = dom.append(actions, dom.$('.model-picker-comparison-leading'));
		let stepStatus: HTMLElement | undefined;
		if (step.canGoBack) {
			const backLabel = step.backLabel ?? localize('modelPicker.comparison.back', "Back");
			// Unthemed, so the quiet text style from CSS applies instead of the secondary button fill.
			const back = store.add(new Button(leading, {
				...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: backLabel,
				buttonSecondaryBackground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryForeground: undefined, buttonSecondaryBorder: undefined,
			}));
			back.label = `$(${Codicon.chevronLeft.id}) ${backLabel}`;
			back.element.classList.add('model-picker-comparison-back');
			store.add(back.onDidClick(() => showStep(() => comparison.back())));
		} else {
			stepStatus = dom.append(leading, dom.$('span.model-picker-comparison-status'));
		}
		// Done and Next keep their places and are disabled until the selection can be used.
		const trailing = dom.append(actions, dom.$('.model-picker-comparison-trailing'));
		const done = store.add(new Button(trailing, { ...defaultButtonStyles }));
		done.label = localize('modelPicker.comparison.done', "Done");
		done.element.classList.add('model-picker-comparison-done');
		store.add(done.onDidClick(() => {
			comparison.finish();
			this._finishingComparison = true;
			this._widget.hide();
		}));
		const next = store.add(new Button(trailing, { ...defaultButtonStyles, secondary: true }));
		next.label = step.nextLabel ?? localize('modelPicker.comparison.next', "Next");
		next.element.classList.add('model-picker-comparison-next');
		store.add(next.onDidClick(() => showStep(() => comparison.next())));
		// Checking a model updates the rows in place, so the footer follows the comparison state.
		store.add(autorun(reader => {
			const current = comparison.state.read(reader);
			if (!current) {
				return;
			}
			done.enabled = current.canFinish;
			next.enabled = current.canGoNext;
			dom.setVisibility(current.hasNextStep ?? current.canGoNext, next.element);
			if (stepStatus) {
				stepStatus.textContent = current.status?.text ?? '';
				stepStatus.classList.toggle('warning', !!current.status?.warning);
			}
		}));
		return store;
	}

	private _buildItems(destination: IModelPickerDestination, sections: IModelPickerSections, context: ITabbedModelPickerContext): IActionListItem<IActionWidgetDropdownAction>[] {
		const isBuiltIn = destination.id === MODEL_PICKER_BUILT_IN_DESTINATION;
		const items: IActionListItem<IActionWidgetDropdownAction>[] = isBuiltIn ? this._buildRoutingItems(context) : [];
		// A plan that grants only Auto still lists the models it could unlock, so the
		// welcome body is reserved for having genuinely nothing to say.
		if (!items.length && !destination.models.length && !sections.unavailable.length) {
			return [];
		}
		const appendSection = (
			label: string | undefined,
			models: readonly ILanguageModelChatMetadataAndIdentifier[],
			unavailable: readonly IModelPickerUnavailableEntry[] = [],
		) => {
			if (!models.length && !unavailable.length) {
				return;
			}
			// An unlabelled run still needs a rule when something precedes it.
			if (label || items.length) {
				items.push({ kind: ActionListItemKind.Separator, label });
			}
			for (const model of models) {
				items.push(this._createModelItem(model, context, undefined));
			}
			// Listed after the models that can be picked, so the section leads with what works.
			for (const unavailableEntry of unavailable) {
				const { unavailableContext } = context;
				items.push(createUnavailableModelItem(
					unavailableEntry.id,
					unavailableEntry.entry,
					this._getUnavailableReason(unavailableEntry, context),
					unavailableContext.manageSettingsUrl,
					unavailableContext.organizationSupport,
					unavailableContext.updateStateType,
					this._entitlementService,
				));
			}
		};

		appendSection(localize('chat.modelPicker.pinned', "Pinned"), sections.pinned);
		// The shortlist is the default state, so it goes unlabelled. When Copilot offers no
		// model to pick by hand, though, the plan is Auto alone, and the models it lacks
		// are headed as what an upgrade would add.
		const upsellLabel = isBuiltIn && !this._fallbackModel(context)
			? this._getUpsellSectionLabel(sections.unavailable, context)
			: undefined;
		if (upsellLabel) {
			appendSection(undefined, sections.suggested);
			appendSection(upsellLabel, [], sections.unavailable);
		} else {
			appendSection(undefined, sections.suggested, sections.unavailable);
		}

		if (sections.other.length) {
			const collapsible = hasPromotedModels(sections);
			const section = collapsible ? OTHER_MODELS_SECTION : undefined;
			if (collapsible) {
				const label = localize('chat.modelPicker.otherModels', "Other Models");
				const count = sections.other.length;
				items.push({
					item: { id: 'otherModels', enabled: true, checked: false, class: undefined, tooltip: label, label, run: () => { } },
					kind: ActionListItemKind.Action,
					label,
					ariaDescription: localize('chat.modelPicker.otherModelsCount', "{0} more models", count),
					group: { title: '', icon: Codicon.chevronDown },
					hideIcon: false,
					section: OTHER_MODELS_SECTION,
					isSectionToggle: true,
					className: 'chat-model-picker-section-toggle',
				});
			}
			for (const model of sections.other) {
				items.push(this._createModelItem(model, context, section));
			}
		}
		return items;
	}

	/**
	 * Every model in one destination as flat rows, for searching. Sections would only
	 * get in the way of a result list, but each row still names its provider.
	 */
	private _buildSearchItems(destination: IModelPickerDestination, sections: IModelPickerSections, context: ITabbedModelPickerContext): IActionListItem<IActionWidgetDropdownAction>[] {
		const routingModels = destination.id === MODEL_PICKER_BUILT_IN_DESTINATION
			? [this._autoModel(context)].filter((model): model is ILanguageModelChatMetadataAndIdentifier => !!model)
			: [];
		const modelToProviderGroup = this._modelToProviderGroup(context);
		return [...sections.pinned, ...sections.suggested, ...sections.other, ...routingModels]
			.sort((left, right) => compareModelNames(left.metadata.name, right.metadata.name))
			.map(model => this._createModelItem(model, context, undefined, getModelProviderLabel(model, this._languageModelsService, modelToProviderGroup)));
	}

	/**
	 * Auto, listed like any other model, with its configuration in its details.
	 */
	private _buildRoutingItems(context: ITabbedModelPickerContext): IActionListItem<IActionWidgetDropdownAction>[] {
		const items: IActionListItem<IActionWidgetDropdownAction>[] = [];
		const auto = this._autoModel(context);
		const comparing = !!context.comparison?.state.get();
		if (auto && (!comparing || isModelComparisonSupported(auto))) {
			items.push(this._createModelItem(auto, context));
		}
		return items;
	}

	private _getUnavailableReason({ entry, needsUpdate }: IModelPickerUnavailableEntry, context: ITabbedModelPickerContext): ReturnType<typeof getUnavailableReason> {
		return needsUpdate ? 'update' : getUnavailableReason(entry, this._entitlementService, context.unavailableContext.currentVSCodeVersion);
	}

	/** Heads models the plan lacks when every one of them is unlocked by upgrading. */
	private _getUpsellSectionLabel(unavailable: readonly IModelPickerUnavailableEntry[], context: ITabbedModelPickerContext): string | undefined {
		return unavailable.length && unavailable.every(entry => this._getUnavailableReason(entry, context) === 'upgrade')
			? localize('chat.modelPicker.upgradeForMoreModels', "Upgrade for More Models")
			: undefined;
	}

	private _getOrganizationDefaultBadges(model: ILanguageModelChatMetadataAndIdentifier, context: ITabbedModelPickerContext): IActionListItem<IActionWidgetDropdownAction>['additionalBadges'] {
		const defaultModel = this._getOrganizationDefaultForModel(model, context);
		return defaultModel ? [{
			label: organizationDefaultLabel,
			className: 'chat-model-picker-org-default-badge',
			tooltip: getOrganizationDefaultDescription(defaultModel),
		}] : undefined;
	}

	private _createModelItem(
		model: ILanguageModelChatMetadataAndIdentifier,
		context: ITabbedModelPickerContext,
		section?: string,
		providerLabel?: string,
	): IActionListItem<IActionWidgetDropdownAction> {
		const comparison = context.comparison;
		const step = comparison?.state.get();
		const useModelConfigurationSchema = !!step;
		const comparisonChecked = !!step?.selectedModelIds.includes(model.identifier);
		const comparisonDisabled = !!step?.multiple && !comparisonChecked && step.selectedModelIds.length >= step.maxSelections;
		const { action, ariaDescription } = createModelAction(model, step ? undefined : context.selectedModelId, next => {
			if (comparison && step) {
				// Choosing models to compare supersedes a pending selection.
				this._selectionVersion++;
				comparison.select(model.identifier);
				this._widget.refreshActiveList({
					focusItemId: model.identifier,
					focusFilter: this._searchVisible,
					preserveScrollPosition: true,
					preserveSize: true,
				});
				return;
			}
			this._selectionVersion++;
			const pair = this._speedVariants.get(next.identifier);
			const selected = pair
				? getPreferredSpeedVariant(pair, this._context?.selectedModelId, this._preferredSpeedVariants.get(pair.standard.identifier))
				: next;
			this._applyModelSelection(selected, this._context ?? context);
		}, section, true);
		const routingModel = isAutoModel(model);
		const modelBadge = getModelBadge(model, { providerLabel });
		// A routing model's detail, e.g. Auto's discount, is its badge when nothing outranks it.
		const routingBadge = !modelBadge && routingModel ? model.metadata.detail : undefined;
		const badgeClassName = modelBadge
			? `chat-model-picker-badge-${modelBadge.tone}`
			: routingBadge ? 'chat-model-picker-badge-preview' : undefined;
		const rowLabel = model.metadata.name;
		const baseSummary = getModelConfigSummary(model, context.configurationAccess, useModelConfigurationSchema);
		const variants = comparison && step?.multiple && comparisonChecked ? comparison.getVariants(model.identifier) : [];
		// A compared row with variants also names how many extra attempts of it are queued, e.g.
		// "High · 1M +1", so the list reflects the comparison's real attempt count at a glance.
		const summary = variants.length && baseSummary ? localize('chat.modelPicker.comparisonSummaryWithVariants', "{0} +{1}", baseSummary, variants.length) : baseSummary;
		const configDescription = getModelConfigDescription(model, context.configurationAccess, useModelConfigurationSchema);
		const defaultModel = this._getOrganizationDefaultForModel(model, context);
		const defaultDescription = defaultModel && getOrganizationDefaultDescription(defaultModel);
		return {
			item: {
				...action,
				label: rowLabel,
				tooltip: rowLabel === action.label ? action.tooltip : rowLabel,
				checked: step ? comparisonChecked : action.checked,
				enabled: step ? !comparisonDisabled : action.enabled,
			},
			kind: ActionListItemKind.Action,
			label: rowLabel,
			description: modelBadge || routingBadge ? undefined : action.description,
			badge: modelBadge?.text ?? routingBadge,
			additionalBadges: [
				...(this._getOrganizationDefaultBadges(model, context) ?? []),
				...(context.agentModelPreferences && resolveAgentModelPreferences(context.agentModelPreferences.models, context.models).some(candidate => candidate.identifier === model.identifier)
					? [{ label: context.agentModelPreferences.required ? localize('chat.modelPicker.agentRequired', "Agent Required") : localize('chat.modelPicker.agentPreferred', "Agent Preferred") }]
					: []),
			],
			ariaDescription: [ariaDescription, configDescription].filter(Boolean).join(', '),
			// Right Arrow on the row opens the same details as its button.
			opensDialog: true,
			group: { title: '', icon: step ? (comparisonChecked ? Codicon.check : Codicon.blank) : action.icon ?? ThemeIcon.fromId(action.checked ? Codicon.check.id : Codicon.blank.id) },
			// Choosing several models reads as checkboxes; a single role keeps the plain check mark.
			iconClasses: step?.multiple ? ['chat-model-picker-comparison-checkbox', ...(comparisonChecked ? ['checked', ...ThemeIcon.asClassNameArray(Codicon.check)] : [])] : undefined,
			hideIcon: false,
			section,
			disabled: comparisonDisabled,
			className: ['chat-model-picker-model', ...(!step && action.checked ? ['chat-model-picker-current'] : []), ...(step?.multiple && comparisonChecked ? ['chat-model-picker-comparison-checked'] : []), ...(badgeClassName ? [badgeClassName] : [])].join(' '),
			toolbarLabels: true,
			toolbarActions: [this._createDetailsAction(model, rowLabel, summary)],
			toolbarDialogActionIds: [MODEL_DETAILS_ACTION_ID],
			tooltip: [rowLabel, summary, defaultDescription].filter(Boolean).join(' \u00b7 '),
		};
	}

	private _createDetailsAction(model: ILanguageModelChatMetadataAndIdentifier, name: string, summary?: string): IAction {
		return toAction({
			id: MODEL_DETAILS_ACTION_ID,
			label: summary ?? localize('chat.modelPicker.details', "Details"),
			tooltip: summary
				? localize('chat.modelPicker.configurationDetails', "{0} Details, {1}", name, summary)
				: localize('chat.modelPicker.modelDetails', "{0} Details", name),
			run: () => this._showModelDetails(model, true),
		});
	}

	/** Opens a row's details from the keyboard, as its details button does, and returns to the row on Back. */
	private _openItemDetails(item: IActionListItem<IActionWidgetDropdownAction>): boolean {
		const context = this._context;
		const itemId = item.item?.id;
		if (!context || !itemId) {
			return false;
		}
		const model = item.toolbarActions?.some(action => action.id === MODEL_DETAILS_ACTION_ID)
			? context.models.find(candidate => candidate.identifier === itemId)
			: undefined;
		if (!model) {
			return false;
		}
		this._showModelDetails(model, true, true);
		return true;
	}

	/**
	 * Shows a queued effort variant in the model's open Details card and in its row, which
	 * only changes the row's summary, so the popup keeps its size once Details closes.
	 */
	private _refreshComparisonVariants(model: ILanguageModelChatMetadataAndIdentifier, context: ITabbedModelPickerContext): void {
		this._getModelCard(model, this._context ?? context).refresh();
		this._widget.refreshActiveList({ preserveScrollPosition: true, preserveSize: true });
	}

	private _getModelCard(model: ILanguageModelChatMetadataAndIdentifier, context: ITabbedModelPickerContext): ModelCard {
		let selectionVersion = this._selectionVersion;
		const routingModel = isAutoModel(model);
		const comparisonStep = context.comparison?.state.get();
		const isCheckedAttempt = !!(context.comparison && comparisonStep?.multiple && comparisonStep.selectedModelIds.includes(model.identifier));
		const cardOptions: IModelCardOptions = {
			model,
			configurationAccess: context.configurationAccess,
			isUBB: context.isUBB,
			openerService: this._openerService,
			isPinned: this._pinnedVariantIds(model.identifier, context).length > 0,
			organizationDefault: this._getOrganizationDefaultForModel(model, context),
			externalHeader: true,
			pricingDisclosure: this._pricingDisclosure,
			speedVariants: this._speedVariants.get(model.identifier),
			comparisonVariants: isCheckedAttempt ? {
				list: context.comparison!.getVariants(model.identifier),
				onAdd: (configuration, label, baseConfiguration) => {
					context.comparison!.addVariant(model.identifier, configuration, label, baseConfiguration);
					this._refreshComparisonVariants(model, context);
				},
				onRemove: index => {
					context.comparison!.removeVariant(model.identifier, index);
					this._refreshComparisonVariants(model, context);
				},
			} : undefined,
			onWillSelect: () => { selectionVersion = ++this._selectionVersion; },
			onSelect: next => {
				if (selectionVersion === this._selectionVersion && this._widget.isVisible && next.identifier !== (this._context ?? context).selectedModelId) {
					this._rememberSpeedVariant(next.identifier);
					this._detailsModelId = next.identifier;
					this._applyModelSelection(next, this._context ?? context);
				}
			},
			selectModelOnConfigurationChange: !context.comparison?.state.get(),
			useModelConfigurationSchema: !!comparisonStep,
			onDidAccept: () => {
				this.refresh();
			},
			onTogglePin: context.onTogglePin && !routingModel
				? pinned => this._togglePin(model.identifier, pinned)
				: undefined,
			onDidChangeConfiguration: (...change) => {
				const [group, key, , toValue] = change;
				if (context.comparison?.state.get() && group === MODEL_CONFIG_GROUP_EFFORT && isComparisonConfigurationValue(toValue)) {
					context.comparison?.reconcileVariants?.(model.identifier, { [key]: toValue });
				}
				context.onConfigurationChanged(model, ...change);
			},
		};
		const key = this._speedVariants.get(model.identifier)?.standard.identifier ?? model.identifier;
		let card = this._detailsModelId === model.identifier ? this._detailsCard : undefined;
		card ??= this._cards.get(key);
		if (card) {
			card.update(cardOptions);
		} else {
			card = new ModelCard(cardOptions);
			this._cards.set(key, card);
		}
		return card;
	}

	private _showModelDetails(model: ILanguageModelChatMetadataAndIdentifier, focusConfiguration = false, returnFocusToRow = false): void {
		const context = this._context;
		if (!context) {
			return;
		}
		this._selectionVersion++;
		this._detailsCard = undefined;
		this._detailsModelId = model.identifier;
		const card = this._getModelCard(model, context);
		card.refresh();
		this._detailsCard = card;
		this._widget.showDetails({
			label: localize('chat.modelPicker.modelDetails', "{0} Details", model.metadata.name),
			backLabel: localize('chat.modelPicker.backToModels', "Back to Models"),
			renderHeader: container => {
				container.appendChild(card.headerElement);
				return toDisposable(() => card.headerElement.remove());
			},
			render: container => {
				const store = new DisposableStore();
				const hint = context.configurationCacheBreakHint;
				if (hint) {
					const message = hint.link ? `${hint.text} [${hint.link.label}](${hint.link.uri.toString()})` : hint.text;
					const banner = createMessageBanner(message, 'chat-model-picker-configuration-hint', Codicon.info, store, this._openerService);
					const actions = store.add(new ActionBar(banner));
					actions.push(toAction({
						id: 'chat.modelPicker.dismissConfigurationHint',
						label: localize('chat.modelPicker.dismissConfigurationHint', "Dismiss Hint"),
						class: ThemeIcon.asClassName(Codicon.close),
						run: () => {
							hint.dismiss();
							card.focus();
							banner.remove();
							if (this._context) {
								this._context = { ...this._context, cacheBreakHint: undefined, configurationCacheBreakHint: undefined };
							}
							this._widget.refreshActiveList();
						},
					}), { icon: true, label: false });
					container.appendChild(banner);
				}
				container.appendChild(card.element);
				store.add(toDisposable(() => card.element.remove()));
				return store;
			},
			focus: container => {
				if (focusConfiguration) {
					card.focus();
				} else {
					container.focus();
				}
			},
			restoreFocus: () => returnFocusToRow
				? this._widget.focusItem(this._detailsModelId ?? model.identifier)
				: this._widget.focusItemAction(this._detailsModelId ?? model.identifier, MODEL_DETAILS_ACTION_ID),
			onBack: () => {
				this._selectionVersion++;
				this._detailsModelId = undefined;
				this._detailsCard = undefined;
			},
		});
	}

	private _togglePin(modelIdentifier: string, pinned: boolean): void {
		const context = this._context;
		if (!context?.onTogglePin) {
			return;
		}
		const pinnedVariantIds = this._pinnedVariantIds(modelIdentifier, context);
		if (pinned) {
			context.onTogglePin(modelIdentifier, true);
		} else {
			for (const id of pinnedVariantIds) {
				context.onTogglePin(id, false);
			}
		}
		this._context = {
			...context,
			pinnedModelIds: pinned
				? [...context.pinnedModelIds, modelIdentifier]
				: context.pinnedModelIds.filter(id => !pinnedVariantIds.includes(id)),
		};
		this.refresh();
	}

	private _applyModelSelection(model: ILanguageModelChatMetadataAndIdentifier, context: ITabbedModelPickerContext, resetComparison = true): void {
		if (resetComparison) {
			context.comparison?.reset();
		}
		this._context = { ...context, selectedModelId: model.identifier };
		context.onSelect(model);
	}

	/** Restores a usable manual model from Copilot: never a routing model or another provider. */
	private _fallbackModel(context: ITabbedModelPickerContext): ILanguageModelChatMetadataAndIdentifier | undefined {
		const isCandidate = (model: ILanguageModelChatMetadataAndIdentifier) => !isAutoModel(model)
			&& !isUserProvidedModel(model, this._languageModelsService)
			&& !requiresNewerVSCode(model, context.controlModels, context.unavailableContext.currentVSCodeVersion);
		for (const id of context.pinnedModelIds) {
			const model = context.models.find(candidate => candidate.identifier === id);
			if (model && isCandidate(model)) {
				return model;
			}
		}
		return context.models.find(isCandidate);
	}
}
