/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const MAX_CHARS = 4_000_000;
const MAX_ENTRIES = 20;

const results = new Map<string, string>();

const coreId = (id: string) => id.split('__vscode-')[0];

/** Holds a large tool result until the coding agent's cache takes it. */
export function holdLargeToolResult(id: string, text: string): void {
	const key = coreId(id);
	results.delete(key);
	results.set(key, text.slice(0, MAX_CHARS));
	while (results.size > MAX_ENTRIES) {
		results.delete(results.keys().next().value as string);
	}
}

export function takeLargeToolResult(id: string): string | undefined {
	const key = coreId(id);
	const text = results.get(key);
	results.delete(key);
	return text;
}
