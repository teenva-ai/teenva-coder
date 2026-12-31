/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { IChatWidget } from '../chat.js';

/**
 * Toolbar items keep focus where it was on mousedown, so clicking another input's
 * microphone would leave focus behind. Move it into that input, where capture
 * and its first-run card go; keyboard activation is already inside it.
 */
export function focusChatInputIfElsewhere(widget: IChatWidget): void {
	if (!isAncestorOfActiveElement(widget.input.element)) {
		widget.focusInput();
	}
}
