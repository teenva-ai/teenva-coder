/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { getComparisonKey, isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';

export interface IChatOpenTab {
	readonly sessionResource: URI;
	title: string;
}

export interface IChatOpenTabsState {
	readonly openTabs: readonly string[];
	readonly activeTab: string | undefined;
}

export function defaultNewChatTabTitle(): string {
	return localize('chat.openTabs.newChat', "New Chat");
}

export const ACTION_ID_CHAT_HISTORY = 'workbench.action.chat.history';

/**
 * Ordered open-chat tabs for the Chat view. Closing a tab only removes it from
 * the strip; history deletion is handled separately.
 */
export class ChatOpenTabsModel extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _tabs: IChatOpenTab[] = [];
	private _active: URI | undefined;

	get tabs(): readonly IChatOpenTab[] {
		return this._tabs;
	}

	get activeSessionResource(): URI | undefined {
		return this._active;
	}

	get size(): number {
		return this._tabs.length;
	}

	indexOf(sessionResource: URI): number {
		return this._tabs.findIndex(tab => isEqual(tab.sessionResource, sessionResource));
	}

	has(sessionResource: URI): boolean {
		return this.indexOf(sessionResource) >= 0;
	}

	getTitle(sessionResource: URI): string | undefined {
		return this._tabs[this.indexOf(sessionResource)]?.title;
	}

	/**
	 * Ensures `sessionResource` is in the strip and becomes active.
	 * Returns whether the tab was newly added.
	 */
	open(sessionResource: URI, title?: string): boolean {
		const existing = this.indexOf(sessionResource);
		let added = false;
		if (existing < 0) {
			this._tabs.push({
				sessionResource,
				title: (title?.trim() || defaultNewChatTabTitle()),
			});
			added = true;
		} else if (title?.trim()) {
			this._tabs[existing].title = title.trim();
		}

		const activeChanged = !this._active || !isEqual(this._active, sessionResource);
		this._active = sessionResource;
		if (added || activeChanged) {
			this._onDidChange.fire();
		} else if (title?.trim()) {
			this._onDidChange.fire();
		}
		return added;
	}

	setActive(sessionResource: URI): boolean {
		if (!this.has(sessionResource)) {
			return false;
		}
		if (this._active && isEqual(this._active, sessionResource)) {
			return false;
		}
		this._active = sessionResource;
		this._onDidChange.fire();
		return true;
	}

	setTitle(sessionResource: URI, title: string): void {
		const index = this.indexOf(sessionResource);
		if (index < 0) {
			return;
		}
		const next = title.trim() || defaultNewChatTabTitle();
		if (this._tabs[index].title === next) {
			return;
		}
		this._tabs[index].title = next;
		this._onDidChange.fire();
	}

	/**
	 * Removes a tab. Returns the session that should become active next, or
	 * `undefined` when the strip is empty.
	 */
	close(sessionResource: URI): URI | undefined {
		const index = this.indexOf(sessionResource);
		if (index < 0) {
			return this._active;
		}

		const wasActive = !!this._active && isEqual(this._active, sessionResource);
		this._tabs.splice(index, 1);

		if (this._tabs.length === 0) {
			this._active = undefined;
			this._onDidChange.fire();
			return undefined;
		}

		if (wasActive) {
			const next = this._tabs[Math.min(index, this._tabs.length - 1)];
			this._active = next.sessionResource;
		}

		this._onDidChange.fire();
		return this._active;
	}

	/** Removes a tab without changing active selection logic beyond close(). */
	remove(sessionResource: URI): URI | undefined {
		return this.close(sessionResource);
	}

	replaceSession(from: URI, to: URI, title?: string): void {
		const index = this.indexOf(from);
		if (index < 0) {
			this.open(to, title);
			return;
		}
		const wasActive = !!this._active && isEqual(this._active, from);
		this._tabs[index] = {
			sessionResource: to,
			title: title?.trim() || this._tabs[index].title || defaultNewChatTabTitle(),
		};
		if (wasActive) {
			this._active = to;
		}
		this._onDidChange.fire();
	}

	toState(): IChatOpenTabsState {
		return {
			openTabs: this._tabs.map(tab => tab.sessionResource.toString()),
			activeTab: this._active?.toString(),
		};
	}

	restore(state: IChatOpenTabsState | undefined, resolveTitle: (resource: URI) => string | undefined): void {
		this._tabs = [];
		this._active = undefined;
		if (!state?.openTabs?.length) {
			this._onDidChange.fire();
			return;
		}

		const seen = new Set<string>();
		for (const raw of state.openTabs) {
			try {
				const resource = URI.parse(raw);
				const key = getComparisonKey(resource);
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				this._tabs.push({
					sessionResource: resource,
					title: resolveTitle(resource) || defaultNewChatTabTitle(),
				});
			} catch {
				// skip invalid
			}
		}

		if (state.activeTab) {
			try {
				const active = URI.parse(state.activeTab);
				if (this.has(active)) {
					this._active = active;
				}
			} catch {
				// ignore
			}
		}
		if (!this._active && this._tabs.length) {
			this._active = this._tabs[this._tabs.length - 1].sessionResource;
		}
		this._onDidChange.fire();
	}
}
