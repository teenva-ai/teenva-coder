/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../base/common/hash.js';

const MAX_LENGTH = 64;
const MAX_SERVER_LENGTH = 20;
const HASH_LENGTH = 7;
const PREFIX = 'mcp_';
const PATTERN = new RegExp(`^${PREFIX}[\\w-]+_[0-9a-z]{${HASH_LENGTH}}$`);

/** What tells one MCP tool of the window from all others. */
export interface IClientMcpTool {
	readonly collectionId: string;
	readonly definitionId: string;
	readonly serverLabel: string;
	readonly toolName: string;
}

function clean(value: string, max: number, fallback: string): string {
	return value.replace(/[^\w-]+/g, '_').slice(0, max).replace(/^_+|_+$/g, '') || fallback;
}

/**
 * The name the model sees for an MCP tool of the window: `mcp_<server>_<tool>_<hash>`.
 * It depends only on the tool itself, never on the other tools. So the name stays the same when servers come and go,
 * and the hash keeps tools apart when servers share a label or a name was cleaned or cut.
 */
export function getClientMcpToolName(tool: IClientMcpTool): string {
	const id = (hash([tool.collectionId, tool.definitionId, tool.toolName]) >>> 0).toString(36).padStart(HASH_LENGTH, '0');
	const server = clean(tool.serverLabel.toLowerCase(), MAX_SERVER_LENGTH, 'server');
	const name = clean(tool.toolName, MAX_LENGTH - PREFIX.length - server.length - HASH_LENGTH - 2, 'tool');
	return `${PREFIX}${server}_${name}_${id}`;
}

export function isClientMcpToolName(name: string): boolean {
	return name.length <= MAX_LENGTH && PATTERN.test(name);
}

/** A readable form of the name, for when the title is not known. */
export function describeClientMcpToolName(name: string): string {
	return name.slice(PREFIX.length, -HASH_LENGTH - 1).replace(/_+/g, ' ');
}
