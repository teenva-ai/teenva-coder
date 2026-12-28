/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { describeClientMcpToolName, getClientMcpToolName, isClientMcpToolName, type IClientMcpTool } from '../../common/clientMcpToolName.js';

suite('Client MCP tool names', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tool = (serverLabel: string, toolName: string, definitionId = serverLabel): IClientMcpTool => ({ collectionId: 'user', definitionId, serverLabel, toolName });

	test('are readable and stable', () => {
		const name = getClientMcpToolName(tool('GitHub', 'create_issue'));
		assert.match(name, /^mcp_github_create_issue_[0-9a-z]{7}$/);
		assert.strictEqual(getClientMcpToolName(tool('GitHub', 'create_issue')), name);
		assert.strictEqual(describeClientMcpToolName(name), 'github create issue');
	});

	test('are valid and unique for difficult names', () => {
		const long = 'a'.repeat(100);
		const names = [
			tool('One', 'search'), tool('Two', 'search'),
			tool('Same', 'search', 'first'), tool('Same', 'search', 'second'),
			tool('One', `${long}1`), tool('One', `${long}2`),
			tool('One', 'read.file'), tool('One', 'read/file'),
			tool(long, long), tool('服务器', '工具'), tool('', ''),
		].map(getClientMcpToolName);
		assert.deepStrictEqual(names.filter(name => !/^[\w-]{1,64}$/.test(name) || !isClientMcpToolName(name)), []);
		assert.strictEqual(new Set(names).size, names.length);
	});

	test('do not match tools of the agent or the editor', () => {
		assert.deepStrictEqual(['read_files', 'runTests', 'mcp_tool', 'create_pull_request', 'open_browser_page'].filter(isClientMcpToolName), []);
	});
});
