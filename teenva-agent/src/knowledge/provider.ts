/**
 * Where the runtime gets its `KnowledgeService` from (K4b side of the seam).
 *
 * K4a's `service.ts` exports `getKnowledgeService()`. A host plugs it in with ONE call at start-up:
 *
 *     import { getKnowledgeService } from './knowledge/service.ts';
 *     import { setKnowledgeServiceFactory } from './knowledge/provider.ts';
 *     setKnowledgeServiceFactory(getKnowledgeService);
 *
 * The standalone CLI does it in `cli.ts`, the editor in `teenvaAgent/knowledgeWiring.ts`. Tests call `setKnowledgeService`
 * with a fake. Nothing in the runtime imports `service.ts` directly, so a run with no service (or injection `off`)
 * behaves exactly as before.
 */

import type { KnowledgeService } from './api.ts';

let fixed: KnowledgeService | undefined;
let factory: (() => KnowledgeService | undefined) | undefined;

/** Pins one service (tests, or a host that builds its own). `undefined` clears it. */
export function setKnowledgeService(service: KnowledgeService | undefined): void {
	fixed = service;
}

/** Registers the lazy factory. It is called on every lookup, so it should return a cached singleton. */
export function setKnowledgeServiceFactory(next: (() => KnowledgeService | undefined) | undefined): void {
	factory = next;
}

/** The service for a new session, or undefined when none is available. Never throws. */
export function currentKnowledgeService(): KnowledgeService | undefined {
	if (fixed) {
		return fixed;
	}
	try {
		return factory?.();
	} catch {
		return undefined;
	}
}
