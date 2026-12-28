/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from 'vitest';
import { codingAgentReadOnlyBlock, resetToolTaskSizeMemo, toolTaskSize, trimCodingAgentTools } from './codingAgentToolTrim';

const names = ['read_file', 'grep_search', 'replace_string_in_file', 'run_in_terminal', 'open_browser_page', 'screenshot_page', 'edit_notebook_file', 'github_repo', 'get_vscode_api', 'get_errors'];
const tools = names.map(name => ({ name }));
const keptNames = (result: { tools: Array<{ name: string }> }) => result.tools.map(tool => tool.name);

test('an ordinary agent request keeps the core tools and loses the surfaces it never mentions', () => {
	const result = trimCodingAgentTools(tools, { modeName: 'Agent', prompt: 'Fix the failing test in src/app.ts' });
	expect(keptNames(result)).toEqual(['read_file', 'grep_search', 'replace_string_in_file', 'run_in_terminal', 'get_errors']);
	expect(result.dropped).toEqual(['open_browser_page', 'screenshot_page', 'edit_notebook_file', 'github_repo', 'get_vscode_api']);
});

test('naming a surface brings its tools back', () => {
	expect(keptNames(trimCodingAgentTools(tools, { prompt: 'take a screenshot of the login page' }))).toContain('screenshot_page');
	expect(keptNames(trimCodingAgentTools(tools, { prompt: 'fix the notebook cell' }))).toContain('edit_notebook_file');
	expect(keptNames(trimCodingAgentTools(tools, { prompt: 'search github for the same bug' }))).toContain('github_repo');
	expect(keptNames(trimCodingAgentTools(tools, { prompt: 'add a vscode extension command' }))).toContain('get_vscode_api');
});

test('web and UI work gets the browser tools without naming a browser', () => {
	for (const prompt of ['make the pricing page look better', 'fix the UI of the chat list', 'the CSS of the header is broken', 'add a React component for the cart', 'build a landing page', 'the frontend shows the wrong total', 'make this responsive', 'edit src/App.tsx', 'the submit button does nothing', 'update index.html']) {
		expect(keptNames(trimCodingAgentTools(tools, { modeName: 'Agent', prompt })), prompt).toEqual(expect.arrayContaining(['open_browser_page', 'screenshot_page']));
	}
	for (const prompt of ['fix the SQL migration', 'rename the function parseDate', 'why does the build fail', 'add a unit test for the platform module', 'make the information clearer in the log']) {
		expect(keptNames(trimCodingAgentTools(tools, { modeName: 'Agent', prompt })), prompt).not.toContain('open_browser_page');
	}
});

test('ask mode only reads', () => {
	const result = trimCodingAgentTools(tools, { modeName: 'Ask', prompt: 'how does the loader work in the browser?' });
	expect(keptNames(result)).toEqual(['read_file', 'grep_search', 'open_browser_page', 'screenshot_page', 'get_errors']);
});

test('plan mode only reads', () => {
	const result = trimCodingAgentTools(tools, { modeName: 'Plan', prompt: 'plan the loader change' });
	expect(keptNames(result)).toEqual(['read_file', 'grep_search', 'get_errors']);
	expect(result.dropped).toEqual(expect.arrayContaining(['replace_string_in_file', 'run_in_terminal']));
});

test('ask and plan refuse a write tool even if the model calls it', () => {
	expect(codingAgentReadOnlyBlock('Ask', 'apply_patch')).toMatch(/not available in ask mode/);
	expect(codingAgentReadOnlyBlock('Plan', 'run_in_terminal')).toMatch(/not available in plan mode/);
	expect(codingAgentReadOnlyBlock('Agent', 'apply_patch')).toBeUndefined();
	expect(codingAgentReadOnlyBlock('Ask', 'read_file')).toBeUndefined();
});

test('a request with no text only drops the surface tools', () => {
	expect(trimCodingAgentTools(tools, {}).tools.length).toBe(5);
});

const wide = ['search_subagent', 'explore_subagent', 'execution_subagent', 'switch_agent', 'session_store_sql', 'view_image', 'fetch_webpage', 'runSubagent', 'teenva_agent'];
const withWide = [...names, ...wide].map(name => ({ name }));

test('a small task loses the wide-work tools and keeps delegation entry points', () => {
	const small = trimCodingAgentTools(withWide, { prompt: 'Fix the failing test in src/app.ts', taskSize: 'small' });
	expect(small.dropped).toEqual(expect.arrayContaining(['search_subagent', 'explore_subagent', 'execution_subagent', 'switch_agent', 'session_store_sql', 'view_image', 'fetch_webpage']));
	expect(keptNames(small)).toEqual(expect.arrayContaining(['read_file', 'run_in_terminal', 'get_errors', 'runSubagent', 'teenva_agent']));
});

test('a full task keeps every wide-work tool', () => {
	const full = trimCodingAgentTools(withWide, { prompt: 'Fix the failing test in src/app.ts', taskSize: 'full' });
	expect(keptNames(full)).toEqual(expect.arrayContaining(wide));
});

test('a small task that mentions an image, a URL or subagents gets those tools back', () => {
	expect(keptNames(trimCodingAgentTools(withWide, { prompt: 'fix the layout bug shown in this png', taskSize: 'small' }))).toContain('view_image');
	expect(keptNames(trimCodingAgentTools(withWide, { prompt: 'fix the bug described at https://example.com/issue', taskSize: 'small' }))).toContain('fetch_webpage');
	expect(keptNames(trimCodingAgentTools(withWide, { prompt: 'fix the bug, use a subagent to explore', taskSize: 'small' }))).toContain('explore_subagent');
});

test('the task size comes from the request and is pinned for a conversation', () => {
	resetToolTaskSizeMemo();
	const off = {};
	expect(toolTaskSize({ prompt: 'fix the typo in README.md', sessionKey: 's1' }, off)).toBe('small');
	expect(toolTaskSize({ prompt: 'fix the typo in src/a.ts', sessionKey: 's1' }, off)).toBe('small');
	expect(toolTaskSize({ prompt: 'refactor the whole codebase to a new architecture', sessionKey: 's1' }, off)).toBe('full');
	expect(toolTaskSize({ prompt: 'fix the typo in README.md', sessionKey: 's1' }, off)).toBe('full');
	expect(toolTaskSize({ prompt: 'fix the typo in README.md', sessionKey: 's2' }, off)).toBe('small');
	expect(toolTaskSize({ prompt: 'fix the typo in README.md', sessionKey: 's3' }, { TEENVA_PROMPT_TRIM: '0' })).toBe('full');
	expect(toolTaskSize({ prompt: 'fix the typo in README.md', modeName: 'Ask' }, off)).toBe('full');
});
