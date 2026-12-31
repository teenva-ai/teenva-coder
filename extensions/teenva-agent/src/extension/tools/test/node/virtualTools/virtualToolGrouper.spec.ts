/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LanguageModelToolInformation } from 'vscode';
import { HARD_TOOL_LIMIT } from '../../../../../platform/configuration/common/configurationService';
import { ITestingServicesAccessor } from '../../../../../platform/test/node/services';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { LanguageModelToolMCPSource } from '../../../../../vscodeTypes';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { VIRTUAL_TOOL_NAME_PREFIX, VirtualTool } from '../../../common/virtualTools/virtualTool';
import { VirtualToolGrouper } from '../../../common/virtualTools/virtualToolGrouper';
import { START_GROUPING_AFTER_TOOL_COUNT } from '../../../common/virtualTools/virtualToolsConstants';

function makeMcpSource(label: string): LanguageModelToolMCPSource {
	const source: LanguageModelToolMCPSource = Object.create(LanguageModelToolMCPSource.prototype);
	Object.defineProperties(source, {
		label: { value: label, enumerable: true },
		name: { value: label, enumerable: true },
	});
	return source;
}

function makeTool(name: string, source?: LanguageModelToolMCPSource): LanguageModelToolInformation {
	return {
		name,
		description: `Tool for ${name}`,
		inputSchema: undefined,
		source,
		tags: [],
	};
}

describe('Virtual Tools - Grouper', () => {
	let accessor: ITestingServicesAccessor;

	beforeEach(() => {
		const services = createExtensionUnitTestingServices();
		accessor = services.createTestingAccessor();
	});

	afterEach(() => {
		accessor.dispose();
	});

	function createIssueTools() {
		const builtInTools = Array.from({ length: 51 }, (_, index) => makeTool(`builtin_${index}`));
		const mcpToolCounts = [24, 10, 13];
		const mcpTools = mcpToolCounts.flatMap((count, serverIndex) => {
			const source = makeMcpSource(`server-${serverIndex}`);
			return Array.from({ length: count }, (_, toolIndex) => makeTool(`mcp_${serverIndex}_${toolIndex}`, source));
		});
		return { builtInTools, mcpTools };
	}

	async function groupIssueTools(builtInTools: LanguageModelToolInformation[], mcpTools: LanguageModelToolInformation[]) {
		const root = new VirtualTool(VIRTUAL_TOOL_NAME_PREFIX, '', Infinity, { wasExpandedByDefault: true });
		root.isExpanded = true;
		const grouper = accessor.get(IInstantiationService).createInstance(VirtualToolGrouper);
		await grouper.addGroups(root, [...builtInTools, ...mcpTools]);
		return root;
	}

	let grouper: VirtualToolGrouper;
	let root: VirtualTool;

	beforeEach(() => {
		grouper = accessor.get(IInstantiationService).createInstance(VirtualToolGrouper);
		root = new VirtualTool(VIRTUAL_TOOL_NAME_PREFIX, '', Infinity, { wasExpandedByDefault: true });
		root.isExpanded = true;
	});

	describe('addGroups - basic functionality', () => {
		it('should add tools directly when below START_GROUPING_AFTER_TOOL_COUNT', async () => {
			const tools = Array.from({ length: START_GROUPING_AFTER_TOOL_COUNT - 1 }, (_, i) =>
				makeTool(`tool_${i}`)
			);

			await grouper.addGroups(root, tools);

			expect(root.contents).toEqual(tools);
		});

		it('should group tools when above START_GROUPING_AFTER_TOOL_COUNT', async () => {
			const tools = Array.from({ length: START_GROUPING_AFTER_TOOL_COUNT + 1 }, (_, i) =>
				makeTool(`tool_${i}`)
			);

			await grouper.addGroups(root, tools);

			expect(root.contents.length).toBeGreaterThan(0);
			expect(root.contents.length).toEqual(tools.length);
		});
	});

	describe('addGroups - state preservation', () => {
		it('should preserve expansion state of existing virtual tools', async () => {
			const tools = Array.from({ length: START_GROUPING_AFTER_TOOL_COUNT + 1 }, (_, i) =>
				makeTool(`file_tool_${i}`)
			);

			// First grouping
			await grouper.addGroups(root, tools);

			// Expand a virtual tool
			const virtualTool = root.contents.find(tool => tool instanceof VirtualTool) as VirtualTool;
			if (virtualTool) {
				virtualTool.isExpanded = true;
				virtualTool.lastUsedOnTurn = 5;
			}

			// Second grouping with same tools
			await grouper.addGroups(root, tools);

			// State should be preserved
			const newVirtualTool = root.contents.find(tool =>
				tool instanceof VirtualTool && tool.name === virtualTool?.name
			) as VirtualTool;

			if (newVirtualTool) {
				expect(newVirtualTool.isExpanded).toBe(true);
				expect(newVirtualTool.lastUsedOnTurn).toBe(5);
			}
		});
	});

	describe('edge cases', () => {
		it('should handle empty tool list', async () => {
			await grouper.addGroups(root, []);

			expect(root.contents).toHaveLength(0);
		});

		it('should handle single tool', async () => {
			const tools = [makeTool('single_tool')];

			await grouper.addGroups(root, tools);

			expect(root.contents).toEqual(tools);
		});
	});
	it('keeps all #327424 MCP tools reachable beyond the tool limit', async () => {
		const { builtInTools, mcpTools } = createIssueTools();
		const root = await groupIssueTools(builtInTools, mcpTools);
		const requestTools = [...root.tools()];

		expect({
			input: { builtIn: builtInTools.length, mcp: mcpTools.length },
			output: {
				builtIn: requestTools.filter(tool => tool.name.startsWith('builtin_')).length,
				mcp: requestTools.filter(tool => tool.name.startsWith('mcp_')).length,
				virtualMcpGroups: requestTools.filter(tool => tool.name.startsWith(VIRTUAL_TOOL_NAME_PREFIX)).length,
				reachableMcp: mcpTools.filter(tool => root.find(tool.name)).length,
				totalRequestTools: requestTools.length,
			},
		}).toEqual({
			input: { builtIn: 51, mcp: 47 },
			output: { builtIn: 51, mcp: 34, virtualMcpGroups: 3, reachableMcp: 47, totalRequestTools: 88 },
		});
	});

	it('keeps every fallback-tree expansion path within the hard tool limit', async () => {
		const builtInTools = Array.from({ length: 51 }, (_, index) => makeTool(`builtin_${index}`));
		const source = makeMcpSource('large-server');
		const mcpTools = Array.from({ length: 500 }, (_, index) => makeTool(`mcp_large_${index}`, source));
		const root = await groupIssueTools(builtInTools, mcpTools);
		let maximumVisibleTools = 0;

		for (const tool of mcpTools) {
			const found = root.find(tool.name);
			for (const group of found?.path ?? []) {
				group.isExpanded = true;
			}
			maximumVisibleTools = Math.max(maximumVisibleTools, [...root.tools()].length);
			for (const item of root.all()) {
				if (item instanceof VirtualTool && item !== root) {
					item.isExpanded = false;
				}
			}
		}

		expect({
			reachableMcp: mcpTools.filter(tool => root.find(tool.name)).length,
			withinHardLimit: maximumVisibleTools <= HARD_TOOL_LIMIT,
		}).toEqual({
			reachableMcp: 500,
			withinHardLimit: true,
		});
	});
});
