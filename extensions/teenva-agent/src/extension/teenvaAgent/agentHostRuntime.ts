/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// The Teenva agent for the Agents window. It is built as its own file (`dist/teenvaAgentRuntime.js`) and loaded by the
// agent host process, so nothing in here may import `vscode`.

import { setKnowledgeServiceFactory } from '../../../../../teenva-agent/src/knowledge/provider.ts';
import { getKnowledgeService } from '../../../../../teenva-agent/src/knowledge/service.ts';
import { setBundledPack } from '../../../../../teenva-agent/src/knowledge/bundled.ts';

export { needsBrowserTools } from '../../../../../teenva-agent/src/browser-need.ts';
export { DiskHost } from '../../../../../teenva-agent/src/disk-host.ts';
export { workspaceSessionsDir } from '../../../../../teenva-agent/src/workspace-state.ts';
export { teenvaProfile } from '../../../../../teenva-agent/src/chat-completions.ts';
export { runAgent } from '../../../../../teenva-agent/src/runtime.ts';
export { SteerQueue } from '../../../../../teenva-agent/src/steer.ts';
export { ModelError } from '../../../../../teenva-agent/src/types.ts';

setKnowledgeServiceFactory(getKnowledgeService);

/** Loads the built-in lessons. It is safe to call this more than once. */
export async function loadKnowledge(): Promise<void> {
	// @ts-ignore The pack is a data file that the bundler puts into this file.
	const pack = await import('../../../../../teenva-agent/src/knowledge/pack.json');
	setBundledPack(pack.default ?? pack);
}
