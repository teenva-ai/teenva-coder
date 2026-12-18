/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import type { ContextUsageRetrieval } from '../../../../../teenva-agent/src/code-index/context-usage.ts';

/**
 * Hand-off between the places that retrieve context (the pre-retrieval block) and the turn that later reads and edits
 * files. A retrieval is parked here by workspace root; the running `CodingAgentTurn` takes it at its next tool call, so
 * the order "retrieved, then read" holds for the usage tracker.
 * Ids that start with `local:` come from the local index and are never sent to the backend.
 */
const pending = new Map<string, ContextUsageRetrieval[]>();
const MAX_PENDING = 20;

function key(root: string): string {
	return path.resolve(root);
}

export function noteRetrievalForTurn(root: string, retrieval: ContextUsageRetrieval): void {
	const list = pending.get(key(root)) ?? [];
	list.push(retrieval);
	pending.set(key(root), list.slice(-MAX_PENDING));
}

export function takePendingRetrievals(root: string | undefined): ContextUsageRetrieval[] {
	if (!root) {
		return [];
	}
	const list = pending.get(key(root)) ?? [];
	pending.delete(key(root));
	return list;
}

export function isBackendQueryId(queryId: string): boolean {
	return queryId.length > 0 && !queryId.startsWith('local:');
}
