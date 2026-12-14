/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { getCompactCodicon } from '../../../../platform/theme/common/iconRegistry.js';

export { getCompactCodicon };

export function getChatWorkingProgressIcon(_quality: string | undefined): ThemeIcon {
	return ThemeIcon.modify(Codicon.loading, 'spin');
}

/**
 * Replaces rendered codicon classes with their registered compact variants.
 */
export function compactCodiconsIn(element: HTMLElement): void {
	const visit = (container: Element): void => {
		for (const child of container.children) {
			if (child.classList.contains('codicon')) {
				const iconClass = [...child.classList].find(className => className.startsWith('codicon-') && !className.startsWith('codicon-modifier-'));
				if (iconClass) {
					const icon = ThemeIcon.fromId(iconClass.substring('codicon-'.length));
					const compactIcon = getCompactCodicon(icon);
					if (compactIcon.id !== icon.id) {
						child.classList.replace(iconClass, `codicon-${compactIcon.id}`);
					}
				}
			}
			visit(child);
		}
	};

	visit(element);
}
