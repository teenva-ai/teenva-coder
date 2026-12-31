/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';

/** Where a notice renders: above the sessions tree, or below it. */
export type SessionsListNoticePlacement = 'top' | 'bottom';

export interface ISessionsListNoticeHost {
	readonly container: HTMLElement;
	/** Lays out the sessions tree again after the notice changes its height. */
	relayout(): void;
	readonly onDidChangeVisibility: Event<boolean>;
	isVisible(): boolean;
	focusSessionsList(): void;
}
type NoticeFactory = (instantiation: IInstantiationService, host: ISessionsListNoticeHost) => IDisposable;
const factories: { readonly factory: NoticeFactory; readonly placement: SessionsListNoticePlacement }[] = [];

/** Notices contribute through this slot without the list importing their owners. */
export function registerSessionsListNotice(factory: NoticeFactory, placement: SessionsListNoticePlacement = 'bottom'): void {
	factories.push({ factory, placement });
}

export function createSessionsListNotices(instantiation: IInstantiationService, hosts: Record<SessionsListNoticePlacement, ISessionsListNoticeHost>): IDisposable[] {
	return factories.map(({ factory, placement }) => factory(instantiation, hosts[placement]));
}
