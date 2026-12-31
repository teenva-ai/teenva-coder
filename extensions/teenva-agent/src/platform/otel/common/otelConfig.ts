/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface OTelConfig {
	readonly captureContent: boolean;
	readonly captureIdentity: boolean;
	/**
	 * Maximum size (in characters) for free-form content attributes (prompts,
	 * tool args, etc.). A value of `0` disables truncation entirely (the
	 * default), matching the OTel spec's `AttributeValueLengthLimit` default of
	 * `Infinity`.
	 */
	readonly maxAttributeSizeChars: number;
}

/** Defaults for the in-memory tracer that feeds the agent debug panel. */
export function createDefaultOTelConfig(overrides?: Partial<OTelConfig>): OTelConfig {
	return Object.freeze({
		captureContent: false,
		captureIdentity: false,
		maxAttributeSizeChars: 0,
		...overrides,
	});
}
