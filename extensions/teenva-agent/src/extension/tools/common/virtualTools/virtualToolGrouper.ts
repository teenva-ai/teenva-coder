/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { LanguageModelToolInformation } from 'vscode';
import { ConfigKey, IConfigurationService } from '../../../../platform/configuration/common/configurationService';
import { IExperimentationService } from '../../../../platform/telemetry/common/nullExperimentationService';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry';
import { groupBy } from '../../../../util/vs/base/common/collections';
import { LanguageModelToolExtensionSource, LanguageModelToolMCPSource } from '../../../../vscodeTypes';
import { BuiltInToolGroupHandler } from './builtInToolGroupHandler';
import { VIRTUAL_TOOL_NAME_PREFIX, VirtualTool } from './virtualTool';
import * as Constant from './virtualToolsConstants';
import { TOOLS_AND_GROUPS_LIMIT } from './virtualToolsConstants';
import { IToolCategorization } from './virtualToolTypes';

const SUMMARY_PREFIX = 'Call this tool when you need access to a new category of tools. The category of tools is described as follows:\n\n';
const SUMMARY_SUFFIX = '\n\nBe sure to call this tool if you need a capability related to the above.';

export class VirtualToolGrouper implements IToolCategorization {
	private builtInToolGroupHandler: BuiltInToolGroupHandler;

	constructor(
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IExperimentationService private readonly _expService: IExperimentationService,
	) {
		this.builtInToolGroupHandler = new BuiltInToolGroupHandler();
	}

	/**
	 * Determines if built-in tool grouping should be triggered based on configuration and tool count
	 */
	private shouldTriggerBuiltInGrouping(tools: LanguageModelToolInformation[]): boolean {
		const defaultToolGroupingEnabled = this._configurationService.getExperimentBasedConfig(ConfigKey.Advanced.DefaultToolsGrouped, this._expService);

		return tools.length > Constant.START_BUILTIN_GROUPING_AFTER_TOOL_COUNT && defaultToolGroupingEnabled;
	}

	async addGroups(root: VirtualTool, tools: LanguageModelToolInformation[]): Promise<void> {
		// If there's no need to group tools, just add them all directly;

		// if there are more than START_BUILTIN_GROUPING_AFTER_TOOL_COUNT tools, we should group built-in tools
		// otherwise, follow the existing logic of grouping all tools together
		const shouldGroup = this.shouldTriggerBuiltInGrouping(tools);

		if (!shouldGroup && tools.length < Constant.START_GROUPING_AFTER_TOOL_COUNT) {
			root.contents = tools;
			return;
		}

		const byToolset = groupBy(tools, t => {
			if (t.source instanceof LanguageModelToolExtensionSource) {
				return 'ext_' + t.source.id;
			} else if (t.source instanceof LanguageModelToolMCPSource) {
				return 'mcp_' + t.source.label;
			} else {
				return BuiltInToolGroupHandler.BUILT_IN_GROUP_KEY;
			}
		});

		const previousGroups = new Map</* name */ string, VirtualTool>();
		for (const tool of root.all()) {
			if (tool instanceof VirtualTool) {
				previousGroups.set(tool.name, tool);
			}
		}

		// Separate builtin tools from extension/MCP tools
		const builtinTools = byToolset[BuiltInToolGroupHandler.BUILT_IN_GROUP_KEY] || [];
		const toolsetEntries = Object.entries(byToolset)
			.filter(([key]) => key !== BuiltInToolGroupHandler.BUILT_IN_GROUP_KEY)
			.filter((entry): entry is [string, LanguageModelToolInformation[]] => entry[1] !== undefined);

		const groupedResults: (VirtualTool | LanguageModelToolInformation)[] = [];

		// Handle built-in tools - apply grouping logic if needed
		const shouldGroupBuiltin = this.shouldTriggerBuiltInGrouping(builtinTools);
		if (shouldGroupBuiltin) {
			const builtinGroups = this.builtInToolGroupHandler.createBuiltInToolGroups(builtinTools);
			groupedResults.push(...builtinGroups);
		} else {
			// Add builtin tools directly without grouping
			groupedResults.push(...builtinTools);
		}

		// Process extension/MCP tools per-toolset with proportional slot allocation
		if (toolsetEntries.length > 0) {
			// Calculate available slots after accounting for builtin tools/groups
			const builtinSlotCount = groupedResults.length;
			const availableSlots = TOOLS_AND_GROUPS_LIMIT - builtinSlotCount;
			const slotAllocation = this._allocateSlots(toolsetEntries, availableSlots);

			// Process each toolset individually
			const toolsetGrouped = toolsetEntries.map(([toolsetKey, tools]) => {
				const allocatedSlots = slotAllocation.get(toolsetKey) || 0;
				return allocatedSlots > 0 ? this._processToolset(tools, allocatedSlots) : [];
			});

			groupedResults.push(...toolsetGrouped.flat());
		}

		root.contents = VirtualToolGrouper.deduplicateGroups(groupedResults);

		// Send telemetry for per-toolset processing
		if (toolsetEntries.length > 0) {
			const totalToolsToGroup = toolsetEntries.reduce((sum, [, tools]) => sum + tools.length, 0);
			const totalGroupsCreated = groupedResults.filter(item => item instanceof VirtualTool).length;

			/* __GDPR__
				"virtualTools.perToolsetGenerate" : {
					"owner": "connor4312",
					"comment": "Reports information about the per-toolset generation of virtual tools.",
					"toolsetsProcessed": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of toolsets processed", "isMeasurement": true },
					"toolsBefore": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of tools before categorization", "isMeasurement": true },
					"groupsAfter": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of groups after categorization", "isMeasurement": true },
					"builtinTools": { "classification": "SystemMetaData", "purpose": "FeatureInsight", "comment": "Number of builtin tools added directly", "isMeasurement": true }
				}
			*/
			this._telemetryService.sendMSFTTelemetryEvent('virtualTools.perToolsetGenerate', {}, {
				toolsetsProcessed: toolsetEntries.length,
				toolsBefore: totalToolsToGroup,
				groupsAfter: totalGroupsCreated,
				builtinTools: builtinTools.length,
			});
		}

		for (const tool of root.all()) {
			if (tool instanceof VirtualTool) {
				const prev = previousGroups.get(tool.name);
				if (prev) {
					tool.copyStateFrom(prev);
				}
			}
		}
	}

	public static deduplicateGroups(grouped: readonly (VirtualTool | LanguageModelToolInformation)[]) {
		const seen = new Set<string>();
		const result: (VirtualTool | LanguageModelToolInformation)[] = [];

		for (const item of grouped) {
			let name = item.name;
			let counter = 1;

			// Find a unique name by adding numeric suffix if needed
			while (seen.has(name)) {
				counter++;
				name = `${item.name}_${counter}`;
			}

			// Create new virtual tool with unique name if needed
			if (item instanceof VirtualTool && name !== item.name) {
				const renamedTool = item.cloneWithNewName(name);
				seen.add(name);
				result.push(renamedTool);
			} else {
				seen.add(name);
				result.push(item);
			}
		}

		return result;
	}

	/**
	 * Allocate slots proportionally to each toolset based on tool count, ensuring every toolset gets at least one slot
	 */
	private _allocateSlots(toolsetEntries: Array<[string, LanguageModelToolInformation[]]>, availableSlots: number): Map<string, number> {
		const allocation = new Map<string, number>();

		// If we have more toolsets than slots, give each one slot
		if (toolsetEntries.length >= availableSlots) {
			for (let i = 0; i < toolsetEntries.length; i++) {
				allocation.set(toolsetEntries[i][0], i < availableSlots ? 1 : 0);
			}
			return allocation;
		}

		// Calculate total tools to group
		const totalTools = toolsetEntries.reduce((sum, [, tools]) => sum + tools.length, 0);

		// Give each toolset at least one slot
		let remainingSlots = availableSlots - toolsetEntries.length;
		for (const [toolsetKey] of toolsetEntries) {
			allocation.set(toolsetKey, 1);
		}

		// Distribute remaining slots proportionally
		if (remainingSlots > 0) {
			const proportions = toolsetEntries.map(([toolsetKey, tools]) => ({
				toolsetKey,
				proportion: tools.length / totalTools,
				toolCount: tools.length
			}));

			// Sort by proportion descending to handle rounding better
			proportions.sort((a, b) => b.proportion - a.proportion);

			// Allocate additional slots based on proportion
			for (const { toolsetKey, proportion } of proportions) {
				const additionalSlots = Math.round(proportion * remainingSlots);
				const slotsToAdd = Math.min(additionalSlots, remainingSlots);
				allocation.set(toolsetKey, allocation.get(toolsetKey)! + slotsToAdd);
				remainingSlots -= slotsToAdd;
			}

			// Distribute any remaining slots to toolsets with the most tools
			while (remainingSlots > 0) {
				for (const { toolsetKey } of proportions) {
					if (remainingSlots <= 0) {
						break;
					}
					allocation.set(toolsetKey, allocation.get(toolsetKey)! + 1);
					remainingSlots--;
				}
			}
		}

		return allocation;
	}

	/**
	 * Process a single toolset based on allocated slots
	 */
	private _processToolset(
		tools: LanguageModelToolInformation[],
		allocatedSlots: number
	): (VirtualTool | LanguageModelToolInformation)[] {
		// If allocated slots >= tool count, return all tools individually
		if (allocatedSlots >= tools.length) {
			return tools;
		}

		return this._createFallbackTools(tools, allocatedSlots);
	}

	private _createFallbackTools(tools: LanguageModelToolInformation[], allocatedSlots: number): (VirtualTool | LanguageModelToolInformation)[] {
		const directTools = tools.slice(0, allocatedSlots - 1);
		const groupedTools = tools.slice(directTools.length);
		const group = this._createFallbackTree(groupedTools);
		return [...directTools, group];
	}

	private _createFallbackTree(tools: LanguageModelToolInformation[]): VirtualTool {
		let depth = 0;
		while (tools.length > (Constant.FALLBACK_TREE_FRONTIER_LIMIT - depth) * 2 ** depth) {
			depth++;
		}

		const namespace = tools[0].name;
		const createNode = (nodeTools: LanguageModelToolInformation[], remainingDepth: number, index: number): VirtualTool => {
			if (remainingDepth === 0) {
				return new VirtualTool(
					`${VIRTUAL_TOOL_NAME_PREFIX}fallback_${namespace}_${index}`,
					`${SUMMARY_PREFIX}Contains the tools: ${nodeTools.map(tool => tool.name).join(', ')}${SUMMARY_SUFFIX}`,
					0,
					{},
					nodeTools,
				);
			}

			const split = Math.ceil(nodeTools.length / 2);
			return new VirtualTool(
				`${VIRTUAL_TOOL_NAME_PREFIX}fallback_${namespace}_${index}`,
				`${SUMMARY_PREFIX}Contains additional tools from this toolset.${SUMMARY_SUFFIX}`,
				0,
				{},
				[
					createNode(nodeTools.slice(0, split), remainingDepth - 1, index * 2),
					createNode(nodeTools.slice(split), remainingDepth - 1, index * 2 + 1),
				],
			);
		};

		return createNode(tools, depth, 1);
	}
}
