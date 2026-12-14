/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatOpenTabs.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../../base/browser/mouseEvent.js';
import { toAction } from '../../../../../../base/common/actions.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ChatOpenTabsModel, defaultNewChatTabTitle } from './chatOpenTabs.js';

export interface IChatOpenTabsStripDelegate {
	openTab(sessionResource: URI): void | Promise<void>;
	closeTab(sessionResource: URI): void | Promise<void>;
	renameTab(sessionResource: URI): void | Promise<void>;
	deleteTab(sessionResource: URI): void | Promise<void>;
}

/**
 * Horizontal closeable tab strip for open chats. Rendered in the Chat view title bar.
 */
export class ChatOpenTabsStrip extends Disposable {

	readonly domNode: HTMLElement;

	private readonly tabsContainer: HTMLElement;
	private readonly tabListeners = this._register(new DisposableStore());

	constructor(
		private readonly model: ChatOpenTabsModel,
		private readonly delegate: IChatOpenTabsStripDelegate,
		private readonly contextMenuService: IContextMenuService,
	) {
		super();

		this.domNode = $('.chat-open-tabs');
		this.tabsContainer = append(this.domNode, $('.chat-open-tabs-list', { role: 'tablist' }));

		this._register(this.model.onDidChange(() => this.render()));
		this.render();
	}

	private render(): void {
		this.tabListeners.clear();
		clearNode(this.tabsContainer);
		const active = this.model.activeSessionResource;

		for (const tab of this.model.tabs) {
			const isActive = !!active && isEqual(active, tab.sessionResource);
			const tabEl = append(this.tabsContainer, $('div.chat-open-tab', {
				role: 'tab',
				tabIndex: isActive ? 0 : -1,
				'aria-selected': String(isActive),
				title: tab.title,
			}));
			tabEl.classList.toggle('active', isActive);

			const label = append(tabEl, $('span.chat-open-tab-label'));
			label.textContent = tab.title || defaultNewChatTabTitle();

			const close = append(tabEl, $('button.chat-open-tab-close', {
				type: 'button',
				title: localize('chat.openTabs.close', "Close"),
				'aria-label': localize('chat.openTabs.closeTab', "Close {0}", tab.title || defaultNewChatTabTitle()),
			}));
			close.classList.add(...ThemeIcon.asClassNameArray(Codicon.close));

			this.tabListeners.add(addDisposableListener(tabEl, EventType.CLICK, e => {
				if (e.target === close || close.contains(e.target as Node)) {
					return;
				}
				void this.delegate.openTab(tab.sessionResource);
			}));

			this.tabListeners.add(addDisposableListener(tabEl, EventType.CONTEXT_MENU, e => {
				EventHelper.stop(e, true);
				const event = new StandardMouseEvent(getWindow(tabEl), e);
				this.contextMenuService.showContextMenu({
					getAnchor: () => event,
					getActions: () => [
						toAction({
							id: 'workbench.action.chat.openTabs.rename',
							label: localize('chat.openTabs.rename', "Rename Chat"),
							run: () => this.delegate.renameTab(tab.sessionResource),
						}),
						toAction({
							id: 'workbench.action.chat.openTabs.delete',
							label: localize('chat.openTabs.delete', "Delete Chat"),
							run: () => this.delegate.deleteTab(tab.sessionResource),
						}),
					],
				});
			}));

			this.tabListeners.add(addDisposableListener(tabEl, EventType.AUXCLICK, e => {
				if (e.button === 1) {
					EventHelper.stop(e, true);
					void this.delegate.closeTab(tab.sessionResource);
				}
			}));

			this.tabListeners.add(addDisposableListener(tabEl, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
					EventHelper.stop(e, true);
					void this.delegate.openTab(tab.sessionResource);
				} else if (event.equals(KeyCode.Delete) || event.equals(KeyCode.Backspace)) {
					EventHelper.stop(e, true);
					void this.delegate.closeTab(tab.sessionResource);
				}
			}));

			this.tabListeners.add(addDisposableListener(close, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				void this.delegate.closeTab(tab.sessionResource);
			}));
		}

		if (active) {
			const activeEl = this.tabsContainer.querySelector('.chat-open-tab.active') as HTMLElement | null;
			activeEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
	}
}
