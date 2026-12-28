/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import type { McpServerSource } from '../common/meta/mcpCustomizationMeta.js';
import { VSCODE_CLIENT_TOOL_NAMES } from '../common/vscodeClientToolNames.js';
import { SERVER_TOOL_NAMES } from './shared/serverToolGroups.js';
import { TEENVA_TOOL_NAMES } from './teenva/teenvaTools.js';

/**
 * Tool names the agent host and its providers define, read from the code that defines each tool. AHP does not
 * carry the runtime's per-tool `safeForTelemetry` flag, so client, MCP and model-supplied names are never trusted.
 */
const telemetrySafeToolNames: ReadonlySet<string> = new Set([
	...TEENVA_TOOL_NAMES,
	...SERVER_TOOL_NAMES,
]);

/** Tools VS Code itself contributes, readable only when a client actually contributed the call. */
const telemetrySafeClientToolNames: ReadonlySet<string> = new Set(VSCODE_CLIENT_TOOL_NAMES);

function isTelemetrySafeToolName(toolName: string, toolSourceKind: string | undefined, mcpSourceKind: McpServerSource | undefined): boolean {
	switch (toolSourceKind) {
		case 'unknown':
			return false;
		case 'client':
			return telemetrySafeClientToolNames.has(toolName) || telemetrySafeToolNames.has(toolName);
		case 'mcp':
			// The runtime reports `builtin` only for servers bundled with it, such as Computer Use and GitHub.
			return mcpSourceKind === 'builtin' || telemetrySafeToolNames.has(toolName);
		default:
			return telemetrySafeToolNames.has(toolName);
	}
}

/**
 * The `toolId` to report on standard telemetry: a tool name the host, a provider, VS Code or a bundled MCP server
 * defines, or a `sha256:` hash of any other name. A tool the session does not offer (`toolSourceKind` `unknown`) is
 * always hashed, because its name is model output.
 */
export function toTelemetryToolId(toolName: string, toolSourceKind?: string, mcpSourceKind?: McpServerSource): string {
	if (isTelemetrySafeToolName(toolName, toolSourceKind, mcpSourceKind)) {
		return toolName;
	}
	return `sha256:${createHash('sha256').update(toolName).digest('hex')}`;
}
