/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/levelUp.css';
import { $, addDisposableListener, append, clearNode, Dimension, DisposableResizeObserver, EventType, getWindow, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IWebviewElement, IWebviewService } from '../../../webview/browser/webview.js';
import { getLevelUpLevelLabel, getLevelUpTopics, ILevelUpAction, ILevelUpTopic, LEVEL_UP_LEVELS, LevelUpLevel } from '../../common/levelUp/levelUpTopics.js';
import { LevelUpEditorInput } from './levelUpEditorInput.js';
import { LevelUpActionKind, LevelUpTopicNavigation, logLevelUpActionRun, logLevelUpAnimation, logLevelUpTopicViewed, parseLevelUpAnimationMessage } from './levelUpTelemetry.js';
import { renderIllustration } from './levelUpIllustration.js';

const SELECTED_TOPIC_STORAGE_KEY = 'chat.levelUp.selectedTopic';

/** Below this width, the topics move above the content. */
const NARROW_WIDTH = 760;

/**
 * Teaches techniques for working with agents, from beginner to advanced. Topics are listed by
 * level on the side; the selected topic shows its explanation, actions to try it, and an animation.
 * When the editor is narrow, the levels are above the content, and only one level shows its topics.
 */
export class LevelUpEditor extends EditorPane {

	static readonly ID = 'workbench.editor.chatLevelUp';

	private root!: HTMLElement;
	private sections!: HTMLElement;
	private scrollable!: DomScrollableElement;
	private text!: HTMLElement;
	private footer!: HTMLElement;
	/** The title of the selected topic. */
	private title: HTMLElement | undefined;
	private webview!: IWebviewElement;

	private readonly navDisposables = this._register(new DisposableStore());
	private readonly topicDisposables = this._register(new DisposableStore());
	private readonly topicButtons = new Map<string, HTMLElement>();
	private readonly levels = new Map<LevelUpLevel, { readonly section: HTMLElement; readonly toggle?: HTMLElement }>();
	private readonly listIdPrefix = `level-up-${generateUuid()}`;

	private readonly allTopics = getLevelUpTopics();
	private topics: readonly ILevelUpTopic[] = [];
	private selectedTopicId: string | undefined;
	private narrow = false;
	/** The level whose topics show when the editor is narrow. */
	private expandedLevel: LevelUpLevel | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService private readonly telemetry: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IWebviewService private readonly webviewService: IWebviewService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(LevelUpEditor.ID, group, telemetry, themeService, storage);
		this.selectedTopicId = this.storage.get(SELECTED_TOPIC_STORAGE_KEY, StorageScope.PROFILE);
	}

	protected createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.level-up-editor'));

		const nav = append(this.root, $('nav.level-up-nav', { 'aria-label': localize('levelUp.topics', "Topics") }));
		const header = append(nav, $('.level-up-nav-header'));
		append(header, $('h2.level-up-nav-title')).textContent = localize('levelUp.title', "Level Up with Teenva AI");
		append(header, $('p.level-up-nav-subtitle')).textContent = localize('levelUp.subtitle', "Techniques for working with agents, from beginner to advanced.");
		this.sections = append(nav, $('.level-up-sections'));
		this._register(addDisposableListener(this.sections, EventType.KEY_DOWN, e => this.onNavKeyDown(new StandardKeyboardEvent(e))));

		const main = $('.level-up-main');
		const topic = append(main, $('article.level-up-topic'));
		this.text = append(topic, $('.level-up-text'));
		const illustration = append(topic, $('.level-up-illustration'));
		this.footer = append(topic, $('.level-up-footer'));
		this.scrollable = this._register(new DomScrollableElement(main, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
		}));
		append(this.root, this.scrollable.getDomNode());
		// The topic and its viewport change size after rendering, such as when its text reflows or a level opens above it.
		const resizeObserver = this._register(new DisposableResizeObserver('levelUpEditor', () => this.scrollable.scanDomNode(), getWindow(parent)));
		this._register(resizeObserver.observe(topic));
		this._register(resizeObserver.observe(this.scrollable.getDomNode()));

		// The webview is mounted once: moving its frame would reload it.
		this.webview = this._register(this.webviewService.createWebviewElement({
			title: localize('levelUp.animation', "Animation"),
			options: { disableServiceWorker: true },
			contentOptions: { allowScripts: true },
			extension: undefined,
		}));
		this.webview.mountTo(illustration, getWindow(illustration));
		// The illustration doesn't scroll, so the wheel over it scrolls the page, as it does elsewhere.
		this._register(this.webview.onDidWheel(e => this.scrollable.delegateScrollFromMouseWheelEvent({ ...e, preventDefault: () => { }, stopPropagation: () => { } })));
		this._register(this.webview.onMessage(e => {
			const message = parseLevelUpAnimationMessage(e.message);
			const topic = this.selectedTopic();
			if (message && topic) {
				logLevelUpAnimation(this.telemetry, topic, message);
			}
		}));

		this._register(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this.whenKeys)) {
				this.render();
			}
		}));
	}

	private applicableTopics(): readonly ILevelUpTopic[] {
		return this.allTopics.filter(topic => !topic.when || this.contextKeyService.contextMatchesRules(topic.when));
	}

	override async setInput(input: LevelUpEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render(LevelUpTopicNavigation.Open);
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			// Hidden editors are detached from the document, which destroys the content of the webview.
			this.webview.reinitializeAfterDismount();
		}
	}

	override layout(dimension: Dimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		const narrow = dimension.width < NARROW_WIDTH;
		this.root.classList.toggle('narrow', narrow);
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.renderNav();
		}
		this.scrollable.scanDomNode();
	}

	override focus(): void {
		super.focus();
		const visible = this.visibleTopicButtons();
		const selected = this.selectedTopicId ? this.topicButtons.get(this.selectedTopicId) : undefined;
		(selected && visible.includes(selected) ? selected : visible[0])?.focus();
	}

	private selectTopic(id: string, navigation: LevelUpTopicNavigation): void {
		const topic = this.topics.find(topic => topic.id === id);
		if (topic) {
			this.selectedTopicId = id;
			this.expandedLevel = topic.level;
			this.storage.store(SELECTED_TOPIC_STORAGE_KEY, id, StorageScope.PROFILE, StorageTarget.USER);
			this.updateNav();
			this.renderTopic();
			logLevelUpTopicViewed(this.telemetry, topic, navigation);
		}
	}

	/** Selects a topic with the Previous or Next button, which goes away with the topic it is in, so focus moves to the new topic's title. */
	private selectTopicFromFooter(id: string, navigation: LevelUpTopicNavigation): void {
		this.selectTopic(id, navigation);
		this.title?.focus();
	}

	private selectedTopic(): ILevelUpTopic | undefined {
		return this.topics.find(topic => topic.id === this.selectedTopicId);
	}

	private get whenKeys(): Set<string> {
		return new Set(this.allTopics.flatMap(topic => topic.when?.keys() ?? []));
	}

	/** @param navigation How the topic that shows was reached, when this shows it to the user for the first time. */
	private render(navigation?: LevelUpTopicNavigation): void {
		this.topics = this.applicableTopics();
		if (!this.topics.some(topic => topic.id === this.selectedTopicId)) {
			this.selectedTopicId = this.topics[0]?.id;
		}
		const topic = this.selectedTopic();
		this.expandedLevel = topic?.level;
		this.renderNav();
		this.renderTopic();
		if (topic && navigation) {
			logLevelUpTopicViewed(this.telemetry, topic, navigation);
		}
	}

	private renderNav(): void {
		const restoreFocus = isAncestorOfActiveElement(this.sections);
		this.navDisposables.clear();
		this.topicButtons.clear();
		this.levels.clear();
		clearNode(this.sections);

		for (const level of LEVEL_UP_LEVELS) {
			const topics = this.topics.filter(topic => topic.level === level);
			if (!topics.length) {
				continue;
			}
			const label = getLevelUpLevelLabel(level);
			const listId = `${this.listIdPrefix}-${level}`;
			const section = append(this.sections, $('section.level-up-section'));
			let toggle: HTMLElement | undefined;
			if (this.narrow) {
				toggle = append(section, $('button.level-up-section-title.level-up-section-toggle', { type: 'button', 'aria-controls': listId }));
				this.navDisposables.add(addDisposableListener(toggle, EventType.CLICK, () => this.expandLevel(level)));
			}
			const title = toggle ?? append(section, $('h3.level-up-section-title'));
			append(title, levelPips(level));
			append(title, $('span.level-up-section-label')).textContent = label;
			if (toggle) {
				append(toggle, $(ThemeIcon.asCSSSelector(Codicon.chevronDown), { 'aria-hidden': 'true' }));
			}

			// The body collapses to nothing, so that a level opens and closes smoothly
			const body = append(section, $('.level-up-section-body'));
			const list = append(append(body, $('.level-up-section-clip')), $('ul.level-up-topic-list', { id: listId, 'aria-label': label }));
			for (const topic of topics) {
				const button = append(append(list, $('li')), $('button.level-up-topic-button', { type: 'button' }));
				button.textContent = topic.keyword;
				this.navDisposables.add(addDisposableListener(button, EventType.CLICK, () => this.selectTopic(topic.id, LevelUpTopicNavigation.List)));
				this.topicButtons.set(topic.id, button);
			}
			this.levels.set(level, { section, toggle });
		}
		this.updateNav();

		if (restoreFocus) {
			this.focus();
		}
	}

	/** Shows the selected topic and, when the editor is narrow, which level shows its topics. */
	private updateNav(): void {
		for (const [id, button] of this.topicButtons) {
			const selected = id === this.selectedTopicId;
			button.classList.toggle('selected', selected);
			if (selected) {
				button.setAttribute('aria-current', 'true');
			} else {
				button.removeAttribute('aria-current');
			}
		}
		for (const [level, { section, toggle }] of this.levels) {
			const expanded = !this.narrow || level === this.expandedLevel;
			section.classList.toggle('expanded', expanded);
			toggle?.setAttribute('aria-expanded', String(expanded));
		}
	}

	private expandLevel(level: LevelUpLevel): void {
		this.expandedLevel = level;
		this.updateNav();
	}

	private visibleTopicButtons(): HTMLElement[] {
		return this.topics
			.filter(topic => !this.narrow || topic.level === this.expandedLevel)
			.map(topic => this.topicButtons.get(topic.id))
			.filter(button => !!button);
	}

	private renderTopic(): void {
		this.topicDisposables.clear();
		clearNode(this.text);
		this.title = undefined;
		clearNode(this.footer);

		const index = this.topics.findIndex(topic => topic.id === this.selectedTopicId);
		const topic = this.topics[index];
		if (!topic) {
			this.webview.setHtml('');
			return;
		}

		const eyebrow = append(this.text, $('.level-up-eyebrow'));
		append(eyebrow, levelPips(topic.level));
		append(eyebrow, $('span')).textContent = getLevelUpLevelLabel(topic.level);
		// The title can take focus, for when the control that had it goes away with the previous topic
		this.title = append(this.text, $('h1.level-up-title', { tabindex: '-1' }));
		this.title.textContent = topic.title;
		append(this.text, $('p.level-up-summary')).textContent = topic.summary;

		append(this.text, $('h2.level-up-steps-title')).textContent = localize('levelUp.howTo', "How to use it");
		const steps = append(this.text, $('ul.level-up-steps'));
		for (const step of topic.steps) {
			const item = append(steps, $('li'));
			if (step.term) {
				append(item, $('strong')).textContent = step.term;
				item.append(' ');
			}
			item.append(step.text);
		}

		if (topic.tip) {
			const tip = append(this.text, $('p.level-up-tip'));
			append(tip, $(ThemeIcon.asCSSSelector(Codicon.lightbulb), { 'aria-hidden': 'true' }));
			append(tip, $('span')).textContent = topic.tip;
		}

		if (topic.actions?.length || topic.links?.length) {
			const actions = append(this.text, $('.level-up-actions'));
			topic.actions?.forEach((action, actionIndex) => {
				const button = this.topicDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: actionIndex > 0 }));
				button.label = action.label;
				this.topicDisposables.add(button.onDidClick(() => this.run(topic, action, LevelUpActionKind.Button, actionIndex === 0)));
			});
			for (const link of topic.links ?? []) {
				this.topicDisposables.add(this.instantiationService.createInstance(Link, actions, { label: link.label, href: '' }, { opener: () => this.run(topic, link, LevelUpActionKind.Link, false) }));
			}
		}

		const previous = this.topics[index - 1];
		const next = this.topics[index + 1];
		if (previous) {
			const button = this.topicDisposables.add(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
			button.label = localize('levelUp.previous', "Previous: {0}", previous.keyword);
			this.topicDisposables.add(button.onDidClick(() => this.selectTopicFromFooter(previous.id, LevelUpTopicNavigation.Previous)));
		}
		if (next) {
			const button = this.topicDisposables.add(new Button(this.footer, { ...defaultButtonStyles, secondary: true }));
			button.element.classList.add('level-up-next');
			button.label = localize('levelUp.next', "Next: {0}", next.keyword);
			this.topicDisposables.add(button.onDidClick(() => this.selectTopicFromFooter(next.id, LevelUpTopicNavigation.Next)));
		}

		this.webview.setHtml(renderIllustration(topic.illustration(), topic.illustrationLabel));
		this.scrollable.setScrollPosition({ scrollTop: 0 });
		this.scrollable.scanDomNode();
	}

	private run(topic: ILevelUpTopic, action: ILevelUpAction, kind: LevelUpActionKind, isPrimary: boolean): void {
		logLevelUpActionRun(this.telemetry, topic, action, kind, isPrimary);
		this.commandService.executeCommand(action.commandId, ...(action.args ?? [])).catch(onUnexpectedError);
	}

	/** The arrow keys move between the topics that show. */
	private onNavKeyDown(event: StandardKeyboardEvent): void {
		const forward = event.equals(KeyCode.DownArrow) || event.equals(KeyCode.RightArrow);
		if (!forward && !event.equals(KeyCode.UpArrow) && !event.equals(KeyCode.LeftArrow)) {
			return;
		}
		const buttons = this.visibleTopicButtons();
		const current = buttons.findIndex(button => button === event.target);
		if (current === -1) {
			return;
		}
		event.preventDefault();
		buttons[(current + (forward ? 1 : -1) + buttons.length) % buttons.length].focus();
	}
}

/** Three steps, filled up to the level, like the levels of a game. */
function levelPips(level: LevelUpLevel): HTMLElement {
	const reached = LEVEL_UP_LEVELS.indexOf(level) + 1;
	const pips = $('span.level-up-pips', { 'aria-hidden': 'true' });
	for (let i = 0; i < LEVEL_UP_LEVELS.length; i++) {
		append(pips, $('span.level-up-pip' + (i < reached ? '.reached' : '')));
	}
	return pips;
}
