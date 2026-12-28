/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getClientMcpToolName } from '../../../common/clientMcpToolName.js';
import type { ToolDefinition } from '../../../common/state/protocol/state.js';
import type { TeenvaMode } from '../../../node/teenva/teenvaRuntime.js';
import { describeTool, pickClientTools } from '../../../node/teenva/teenvaTools.js';

suite('Teenva tools of the window', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function mcpTool(server: string, toolName: string, options: { readOnly?: boolean; description?: string } = {}): ToolDefinition {
		return {
			name: getClientMcpToolName({ collectionId: 'user', definitionId: server, serverLabel: server, toolName }),
			title: `${toolName} (${server})`,
			description: options.description ?? 'Does something',
			annotations: { readOnlyHint: options.readOnly === true },
		};
	}

	const pick = (tools: readonly ToolDefinition[], texts: readonly string[] = ['hello'], mode?: TeenvaMode) => pickClientTools(tools, texts, () => false, mode);
	const names = (tools: readonly ToolDefinition[]) => tools.map(tool => tool.name);

	test('offers MCP tools next to the tools of the editor', () => {
		const tool = mcpTool('GitHub', 'create_issue');
		assert.deepStrictEqual(names(pick([tool, { name: 'runTests' }, { name: 'unknownTool' }])), ['runTests', tool.name]);
	});

	test('offers only read-only MCP tools in plan and ask mode', () => {
		const read = mcpTool('GitHub', 'list_issues', { readOnly: true });
		const write = mcpTool('GitHub', 'create_issue');
		const unknown: ToolDefinition = { ...mcpTool('GitHub', 'other'), annotations: undefined };
		const tools = [{ name: 'runTests' }, read, write, unknown];
		assert.deepStrictEqual(names(pick(tools, ['hello'], 'plan')), ['runTests', read.name]);
		assert.deepStrictEqual(names(pick(tools, ['hello'], 'ask')), ['runTests', read.name]);
		assert.strictEqual(pick(tools, ['hello'], 'agent').length, 4);
	});

	test('limits MCP tools and prefers those the user talks about', () => {
		const many = Array.from({ length: 40 }, (_, index) => mcpTool('Alpha', `tool_${index}`));
		const calendar = mcpTool('Zulu', 'zebra', { description: 'Reads the calendar of a person' });
		const weather = mcpTool('Weather', 'zone');
		const tools = [...many, calendar, weather];
		const picked = names(pick(tools, ['What is in my calendar?', 'And the weather?']));
		assert.strictEqual(picked.length, 30);
		assert.ok(picked.includes(calendar.name) && picked.includes(weather.name));
		assert.deepStrictEqual(names(pick([...tools].reverse(), ['What is in my calendar?', 'And the weather?'])), picked);
		// Parts of words and common words do not count.
		const other = names(pick(tools, ['use the tool for calendars']));
		assert.ok(!other.includes(calendar.name) && !other.includes(weather.name));
	});

	test('cuts long descriptions of MCP tools', () => {
		const tool = mcpTool('GitHub', 'create_issue', { description: 'x'.repeat(5_000) });
		assert.strictEqual(pick([tool])[0].description?.length, 1_001);
		assert.strictEqual(tool.description?.length, 5_000);
	});

	test('shows a readable name when an MCP tool has no title', () => {
		const label = describeTool(mcpTool('GitHub', 'create_issue').name, '{}');
		assert.match(label.displayName.toLowerCase(), /github create issue$/);
	});
});
