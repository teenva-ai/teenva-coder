/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as l10n from '@vscode/l10n';

/**
 * Formats model details with a multiplier suffix for display.
 * Returns "Model Name • 2x" when multiplier is defined, or just "Model Name" otherwise.
 */
export function formatModelDetailsWithMultiplier(modelName: string, multiplier: number | undefined): string {
	return multiplier !== undefined ? l10n.t('{0} \u2022 {1}x', modelName, multiplier) : modelName;
}
