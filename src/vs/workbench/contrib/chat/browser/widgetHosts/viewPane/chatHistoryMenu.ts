/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatHistoryDropdown.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventLike, EventType, getActiveWindow, getWindow, isHTMLElement, isAncestor } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { AnchorAlignment } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { AnchorPosition } from '../../../../../../base/common/layout.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { IMenuEntryActionViewItemOptions, MenuEntryActionViewItem } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { IChatDetail, IChatService } from '../../../common/chatService/chatService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { IChatWidgetService } from '../../chat.js';
import { IAgentSession } from '../../agentSessions/agentSessionsModel.js';
import { IAgentSessionsService } from '../../agentSessions/agentSessionsService.js';

interface IHistorySessionItem {
	readonly sessionResource: URI;
	readonly title: string;
	readonly lastMessageDate: number;
}

function toHistoryItemFromAgentSession(session: IAgentSession): IHistorySessionItem {
	return {
		sessionResource: session.resource,
		title: session.label,
		lastMessageDate: session.timing.lastRequestEnded ?? session.timing.created ?? 0,
	};
}

/** Flatten parent sessions and their children the way the Sessions list exposes them. */
function collectAgentSessions(sessions: readonly IAgentSession[]): IAgentSession[] {
	const out: IAgentSession[] = [];
	for (const session of sessions) {
		out.push(session);
		if (session.children?.length) {
			out.push(...collectAgentSessions(session.children));
		}
	}
	return out;
}

function toHistoryItemFromChatDetail(detail: IChatDetail): IHistorySessionItem {
	return {
		sessionResource: detail.sessionResource,
		title: detail.title,
		lastMessageDate: detail.lastMessageDate,
	};
}

/**
 * History title-bar button that opens the session list dropdown under itself.
 */
export class ChatHistoryActionViewItem extends MenuEntryActionViewItem {

	constructor(
		action: MenuItemAction,
		options: IMenuEntryActionViewItemOptions | undefined,
		private readonly showHistory: (anchor: HTMLElement) => void,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notificationService: INotificationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IThemeService themeService: IThemeService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
	) {
		super(action, options, keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService);
	}

	override async onClick(event: EventLike): Promise<void> {
		EventHelper.stop(event, true);
		if (this.element) {
			this.showHistory(this.element);
		}
	}
}

export interface IChatHistoryMenuCallbacks {
	openSession(sessionResource: URI): Promise<void>;
	onSessionRemoved(sessionResource: URI): void;
	getActiveSessionResource?(): URI | undefined;
}

export interface IChatHistoryMenuOptions {
	/** Anchor the dropdown under this element (History title-bar button). */
	readonly anchor?: HTMLElement;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

type HistorySectionId = 'today' | 'yesterday' | 'week' | 'older';

interface IHistorySection {
	readonly id: HistorySectionId;
	readonly label: string;
	readonly sessions: IHistorySessionItem[];
}

function groupSessionsByDate(sessions: IHistorySessionItem[]): IHistorySection[] {
	const now = Date.now();
	const startOfToday = new Date(now).setHours(0, 0, 0, 0);
	const startOfYesterday = startOfToday - DAY_MS;
	const weekThreshold = now - WEEK_MS;

	const today: IHistorySessionItem[] = [];
	const yesterday: IHistorySessionItem[] = [];
	const week: IHistorySessionItem[] = [];
	const older: IHistorySessionItem[] = [];

	for (const session of sessions) {
		const t = session.lastMessageDate;
		if (t >= startOfToday) {
			today.push(session);
		} else if (t >= startOfYesterday) {
			yesterday.push(session);
		} else if (t >= weekThreshold) {
			week.push(session);
		} else {
			older.push(session);
		}
	}

	const sections: IHistorySection[] = [
		{ id: 'today', label: localize('chat.history.today', "Today"), sessions: today },
		{ id: 'yesterday', label: localize('chat.history.yesterday', "Yesterday"), sessions: yesterday },
		{ id: 'week', label: localize('chat.history.previous7Days', "Previous 7 days"), sessions: week },
		{ id: 'older', label: localize('chat.history.older', "Older"), sessions: older },
	];
	return sections.filter(s => s.sessions.length > 0);
}

/**
 * Shows a Cursor-style chat history dropdown anchored under the History button.
 */
export async function showChatHistoryMenu(
	services: {
		readonly contextViewService: IContextViewService;
		readonly chatService: IChatService;
		readonly agentSessionsService: IAgentSessionsService;
		readonly chatSessionsService: IChatSessionsService;
		readonly dialogService: IDialogService;
		readonly commandService: ICommandService;
		readonly chatWidgetService: IChatWidgetService;
	},
	callbacks: IChatHistoryMenuCallbacks,
	options?: IChatHistoryMenuOptions,
): Promise<void> {
	// Activate + refresh every session-item provider first. `model.resolve(undefined)` only
	// iterates already-registered controllers; without this, History stays empty while the
	// Sessions list (which activates providers as it opens) would show chats.
	await services.chatSessionsService.refreshChatSessionItems(undefined, CancellationToken.None).catch(() => { /* best effort */ });
	await services.agentSessionsService.model.resolve(undefined).catch(() => { /* best effort */ });

	const byResource = new Map<string, IHistorySessionItem>();
	for (const session of collectAgentSessions(services.agentSessionsService.model.sessions)) {
		byResource.set(session.resource.toString(), toHistoryItemFromAgentSession(session));
	}

	// Also fold in local chat-service history so nothing is missed.
	const [live, history] = await Promise.all([
		services.chatService.getLiveSessionItems(),
		services.chatService.getHistorySessionItems(),
	]);
	for (const item of [...live, ...history]) {
		const key = item.sessionResource.toString();
		const existing = byResource.get(key);
		const next = toHistoryItemFromChatDetail(item);
		if (!existing || next.lastMessageDate > existing.lastMessageDate) {
			byResource.set(key, {
				...next,
				title: next.title || existing?.title || localize('chat.history.untitled', "New Chat"),
			});
		}
	}

	const allSessions = [...byResource.values()].sort((a, b) => b.lastMessageDate - a.lastMessageDate);
	const activeSessions: IHistorySessionItem[] = [];
	const archivedSessions: IHistorySessionItem[] = [];
	for (const item of allSessions) {
		if (services.agentSessionsService.model.getSession(item.sessionResource)?.isArchived()) {
			archivedSessions.push(item);
		} else {
			activeSessions.push(item);
		}
	}

	const anchor = options?.anchor;
	const store = new DisposableStore();
	const listStore = store.add(new DisposableStore());
	let showArchived = false;
	let filterText = '';
	let rootEl: HTMLElement | undefined;
	let listEl: HTMLElement | undefined;
	let searchInput: HTMLInputElement | undefined;
	let archivedChevron: HTMLElement | undefined;
	let archivedToggle: HTMLElement | undefined;
	let archivedItemsEl: HTMLElement | undefined;

	const matchesFilter = (item: IHistorySessionItem): boolean => {
		const q = filterText.trim().toLowerCase();
		if (!q) {
			return true;
		}
		const title = (item.title || localize('chat.history.untitled', "New Chat")).toLowerCase();
		return title.includes(q);
	};

	const updateArchivedChrome = () => {
		if (archivedChevron) {
			archivedChevron.className = 'chat-history-dropdown-archived-chevron ' + ThemeIcon.asClassName(showArchived ? Codicon.chevronDown : Codicon.chevronRight);
		}
		archivedToggle?.setAttribute('aria-expanded', String(showArchived));
		if (archivedItemsEl) {
			archivedItemsEl.style.display = showArchived ? '' : 'none';
		}
	};

	const renderSessionRow = (
		parent: HTMLElement,
		item: IHistorySessionItem,
		mode: 'active' | 'archived',
		active: URI | undefined,
	): void => {
		const row = append(parent, $('button.chat-history-dropdown-item', {
			type: 'button',
			title: item.title || localize('chat.history.untitled', "New Chat"),
		}));
		if (active && isEqual(active, item.sessionResource)) {
			row.classList.add('selected');
		}

		const icon = append(row, $(`span.chat-history-dropdown-item-icon${ThemeIcon.asCSSSelector(Codicon.passFilled)}`));
		icon.setAttribute('aria-hidden', 'true');

		const label = append(row, $('span.chat-history-dropdown-item-label'));
		label.textContent = item.title || localize('chat.history.untitled', "New Chat");

		const actions = append(row, $('span.chat-history-dropdown-item-actions'));

		if (mode === 'active') {
			const archiveBtn = append(actions, $('button.chat-history-dropdown-item-action', {
				type: 'button',
				title: localize('chat.history.archive', "Archive"),
				'aria-label': localize('chat.history.archive', "Archive"),
			}));
			archiveBtn.classList.add(...ThemeIcon.asClassNameArray(Codicon.archive));
			listStore.add(addDisposableListener(archiveBtn, EventType.CLICK, async e => {
				EventHelper.stop(e, true);
				const agentSession = services.agentSessionsService.model.getSession(item.sessionResource);
				if (agentSession) {
					agentSession.setArchived(true);
					callbacks.onSessionRemoved(item.sessionResource);
					const idx = activeSessions.findIndex(s => isEqual(s.sessionResource, item.sessionResource));
					if (idx >= 0) {
						archivedSessions.unshift(activeSessions.splice(idx, 1)[0]);
					}
					renderList();
				} else {
					await services.dialogService.info(localize('chat.history.archiveUnavailable', "This chat cannot be archived yet. Open it once from History, then try again."));
				}
			}));
		} else {
			const unarchiveBtn = append(actions, $('button.chat-history-dropdown-item-action', {
				type: 'button',
				title: localize('chat.history.unarchive', "Unarchive"),
				'aria-label': localize('chat.history.unarchive', "Unarchive"),
			}));
			unarchiveBtn.classList.add(...ThemeIcon.asClassNameArray(Codicon.inbox));
			listStore.add(addDisposableListener(unarchiveBtn, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				const agentSession = services.agentSessionsService.model.getSession(item.sessionResource);
				if (agentSession) {
					agentSession.setArchived(false);
					const idx = archivedSessions.findIndex(s => isEqual(s.sessionResource, item.sessionResource));
					if (idx >= 0) {
						activeSessions.unshift(archivedSessions.splice(idx, 1)[0]);
					}
					renderList();
				}
			}));
		}

		const deleteBtn = append(actions, $('button.chat-history-dropdown-item-action', {
			type: 'button',
			title: localize('chat.history.delete', "Delete"),
			'aria-label': localize('chat.history.delete', "Delete"),
		}));
		deleteBtn.classList.add(...ThemeIcon.asClassNameArray(Codicon.trash));
		listStore.add(addDisposableListener(deleteBtn, EventType.CLICK, async e => {
			EventHelper.stop(e, true);
			const confirmed = await services.dialogService.confirm({
				message: localize('chat.history.deleteConfirm', "Are you sure you want to delete this chat?"),
				detail: localize('chat.history.deleteDetail', "This action cannot be undone."),
				primaryButton: localize('chat.history.deleteButton', "Delete"),
			});
			if (!confirmed.confirmed) {
				return;
			}
			try {
				await deleteChatSession(item.sessionResource, services);
				callbacks.onSessionRemoved(item.sessionResource);
				const removeFrom = (list: IHistorySessionItem[]) => {
					const i = list.findIndex(s => isEqual(s.sessionResource, item.sessionResource));
					if (i >= 0) {
						list.splice(i, 1);
					}
				};
				removeFrom(activeSessions);
				removeFrom(archivedSessions);
				renderList();
			} catch (err) {
				await services.dialogService.error(localize('chat.history.deleteFailed', "Failed to delete chat: {0}", toErrorMessage(err)));
			}
		}));

		listStore.add(addDisposableListener(row, EventType.CLICK, async e => {
			if (e.target instanceof HTMLElement && e.target.closest('.chat-history-dropdown-item-action')) {
				return;
			}
			EventHelper.stop(e, true);
			services.contextViewService.hideContextView();
			await callbacks.openSession(item.sessionResource);
		}));
	};

	const renderSections = (parent: HTMLElement, sessions: IHistorySessionItem[], mode: 'active' | 'archived', active: URI | undefined): boolean => {
		const filtered = sessions.filter(matchesFilter);
		const sections = groupSessionsByDate(filtered);
		if (!sections.length) {
			return false;
		}
		for (const section of sections) {
			const header = append(parent, $('div.chat-history-dropdown-section-header'));
			header.textContent = section.label;
			for (const item of section.sessions) {
				renderSessionRow(parent, item, mode, active);
			}
		}
		return true;
	};

	const renderList = (): void => {
		if (!listEl || !archivedItemsEl) {
			return;
		}
		listStore.clear();
		clearNode(listEl);
		clearNode(archivedItemsEl);

		const active = callbacks.getActiveSessionResource?.();
		const hasActive = renderSections(listEl, activeSessions, 'active', active);
		if (!hasActive) {
			append(listEl, $('div.chat-history-dropdown-empty')).textContent = localize('chat.history.empty', "No chat history yet");
		}

		const hasArchived = renderSections(archivedItemsEl, archivedSessions, 'archived', active);
		if (showArchived && !hasArchived) {
			append(archivedItemsEl, $('div.chat-history-dropdown-empty')).textContent = localize('chat.history.archivedEmpty', "No archived chats");
		}
		updateArchivedChrome();
	};

	const render = (container: HTMLElement) => {
		const root = append(container, $('.chat-history-dropdown'));
		rootEl = root;
		root.setAttribute('role', 'dialog');
		root.setAttribute('aria-label', localize('chat.history.title', "Chat History"));

		const search = append(root, $('.chat-history-dropdown-search'));
		const searchIcon = append(search, $(`span.chat-history-dropdown-search-icon${ThemeIcon.asCSSSelector(Codicon.search)}`));
		searchIcon.setAttribute('aria-hidden', 'true');
		searchInput = append(search, $('input.chat-history-dropdown-search-input')) as HTMLInputElement;
		searchInput.type = 'search';
		searchInput.placeholder = localize('chat.history.searchPlaceholder', "Search...");
		searchInput.setAttribute('aria-label', localize('chat.history.searchPlaceholder', "Search..."));

		listEl = append(root, $('.chat-history-dropdown-list'));

		const footer = append(root, $('.chat-history-dropdown-footer'));
		archivedToggle = append(footer, $('button.chat-history-dropdown-archived', { type: 'button' }));
		archivedChevron = append(archivedToggle, $('span.chat-history-dropdown-archived-chevron'));
		const archivedLabel = append(archivedToggle, $('span.chat-history-dropdown-archived-label'));
		archivedLabel.textContent = localize('chat.history.archived', "Archived");
		archivedItemsEl = append(footer, $('.chat-history-dropdown-archived-items'));

		store.add(addDisposableListener(searchInput, EventType.INPUT, () => {
			filterText = searchInput?.value ?? '';
			renderList();
		}));

		store.add(addDisposableListener(archivedToggle, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			showArchived = !showArchived;
			updateArchivedChrome();
		}));

		store.add(addDisposableListener(root, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Escape)) {
				EventHelper.stop(e, true);
				services.contextViewService.hideContextView();
			}
		}));

		// Dismiss when clicking anywhere outside the dropdown (and its History button).
		const targetWindow = getWindow(container);
		store.add(addDisposableListener(targetWindow, EventType.MOUSE_DOWN, e => {
			const target = e.target;
			if (!isHTMLElement(target) || !rootEl) {
				return;
			}
			if (isAncestor(target, rootEl)) {
				return;
			}
			if (anchor && isAncestor(target, anchor)) {
				return;
			}
			services.contextViewService.hideContextView();
		}, true));
		store.add(addDisposableListener(targetWindow, EventType.BLUR, () => {
			services.contextViewService.hideContextView();
		}));

		renderList();
		return store;
	};

	services.contextViewService.showContextView({
		getAnchor: () => {
			if (anchor) {
				return anchor;
			}
			const win = getActiveWindow();
			return { x: Math.max(8, win.innerWidth - 340), y: 40 };
		},
		anchorAlignment: AnchorAlignment.RIGHT,
		anchorPosition: AnchorPosition.BELOW,
		canRelayout: false,
		render: container => {
			const disposable = render(container);
			queueMicrotask(() => searchInput?.focus());
			return disposable;
		},
		onHide: () => store.dispose(),
		focus: () => searchInput?.focus(),
	});
}

/** @internal Exported for tests */
export async function deleteChatSession(
	sessionResource: URI,
	services: {
		readonly chatService: IChatService;
		readonly chatSessionsService: IChatSessionsService;
		readonly chatWidgetService: IChatWidgetService;
		readonly commandService: ICommandService;
	},
): Promise<void> {
	const localId = LocalChatSessionUri.parseLocalSessionId(sessionResource);
	if (localId) {
		await services.chatWidgetService.getWidgetBySessionResource(sessionResource)?.clear();
		await services.chatService.removeHistoryEntry(sessionResource);
		services.commandService.executeCommand('github.copilot.sessionSync.deleteSessionFromCloud', [localId]).catch(() => { /* best effort */ });
		return;
	}

	await services.chatSessionsService.deleteChatSessionItem(sessionResource, CancellationToken.None);
	await services.chatWidgetService.getWidgetBySessionResource(sessionResource)?.clear();
}
