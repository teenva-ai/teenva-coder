/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { MetricsLine } from '../../../../../teenva-agent/src/turn-timing.ts';

/** One finished model turn, as written to `.teenva/sessions/<id>.metrics.jsonl`. */
export interface TurnMetricsEvent {
	workspaceRoot: string;
	sessionId: string;
	line: MetricsLine;
}

type Listener = (event: TurnMetricsEvent) => void;

const listeners = new Set<Listener>();

/** The loop policy publishes here; the status bar listens. No editor imports, so tests can use it. */
export function publishTurnMetrics(event: TurnMetricsEvent): void {
	for (const listener of [...listeners]) {
		try {
			listener(event);
		} catch {
			// A broken listener must not stop the agent.
		}
	}
}

export function onTurnMetrics(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
