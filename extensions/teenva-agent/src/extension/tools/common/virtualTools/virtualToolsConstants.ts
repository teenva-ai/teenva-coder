/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { HARD_TOOL_LIMIT } from '../../../../platform/configuration/common/configurationService';

/** Point after which we'll start grouping tools */
export const START_GROUPING_AFTER_TOOL_COUNT = HARD_TOOL_LIMIT / 2; // 64, currently

export const START_BUILTIN_GROUPING_AFTER_TOOL_COUNT = 20; // Lower bound above which we trigger built-in tool grouping

/**
 * If we have an opportunity to re-collapse during summarization, do so if the
 * number of tools exceeds this threshold.
 */
export const TRIM_THRESHOLD = HARD_TOOL_LIMIT * 3 / 4; // 96, currently

/** Minimum number of tools in a toolset to group, vs always just including them individually. */
export const MIN_TOOLSET_SIZE_TO_GROUP = 2;

/** Maximum number of tools and groups that will be presented to the LLM when all collapsed. */
export const TOOLS_AND_GROUPS_LIMIT = HARD_TOOL_LIMIT - 40;

/** Maximum visible fallback-tree frontier after replacing one collapsed group. */
export const FALLBACK_TREE_FRONTIER_LIMIT = HARD_TOOL_LIMIT - TOOLS_AND_GROUPS_LIMIT + 1;
