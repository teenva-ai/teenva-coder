/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, expect, suite, test, vi } from 'vitest';
import { FileType } from '../../../../platform/filesystem/common/fileTypes';
import { URI } from '../../../../util/vs/base/common/uri';
import * as workspaceContext from '../../../teenvaAgent/workspaceContext';
import { toolCategories, ToolCategory, ToolName } from '../../common/toolNames';
import { ToolRegistry } from '../../common/toolsRegistry';

// Ensure side-effect registration
import '../skillTool';

vi.mock('../../../teenvaAgent/workspaceContext', () => ({
	loadLocalSkill: vi.fn(async () => undefined),
	loadBackendCatalogSkill: vi.fn(async () => undefined),
	loadTeenvaWorkspaceContext: vi.fn(),
	clearTeenvaWorkspaceContextCache: vi.fn(),
}));

/** The tool with an empty `<skills>` list, so every name misses the editor's index. */
async function invokeUnlisted(skill: string): Promise<string> {
	const Tool = ToolRegistry.getTools().find(t => t.toolName === ToolName.Skill)! as unknown as new (...services: unknown[]) => {
		invoke(options: unknown, token: unknown): Promise<{ content: { value: string }[] }>;
	};
	const tool = new Tool(
		{ getWorkspaceFolders: () => [URI.file('/app')] },
		{ parseInstructionIndexFile: () => ({ skills: [] }), getSkillInfo: () => undefined },
		{ readDirectory: async () => [['SKILL.md', FileType.File], ['run.sh', FileType.File]] },
		{}, {}, {},
	);
	const result = await tool.invoke({ input: { skill } }, undefined);
	return result.content.map(part => part.value).join('');
}

suite('SkillTool', () => {
	afterEach(() => {
		vi.mocked(workspaceContext.loadLocalSkill).mockReset();
		vi.mocked(workspaceContext.loadBackendCatalogSkill).mockReset();
	});

	test('loads a local skill the editor does not list, before the server copy', async () => {
		vi.mocked(workspaceContext.loadLocalSkill).mockResolvedValue({ skill: { name: 'deploy', description: 'd', body: 'Run it.' }, file: '/app/.teenva/skills/deploy/SKILL.md' });
		const text = await invokeUnlisted('deploy');
		expect(workspaceContext.loadLocalSkill).toHaveBeenCalledWith(URI.file('/app').fsPath, 'deploy');
		expect(workspaceContext.loadBackendCatalogSkill).not.toHaveBeenCalled();
		expect(text).toContain('<skill-context name="deploy">');
		expect(text).toContain('Run it.');
		expect(text).toContain('  - run.sh');
	});

	test('a rule file loads without the other files of its folder', async () => {
		vi.mocked(workspaceContext.loadLocalSkill).mockResolvedValue({ skill: { name: 'perf', description: 'd', body: 'Measure first.' }, file: '/app/.teenva/rules/perf.md' });
		const text = await invokeUnlisted('perf');
		expect(text).toContain('Measure first.');
		expect(text).not.toContain('Related files');
	});

	test('falls back to the server catalogue, then reports the skill as missing', async () => {
		vi.mocked(workspaceContext.loadBackendCatalogSkill).mockResolvedValue({ name: 'server-only', content: 'Server body' });
		expect(await invokeUnlisted('server-only')).toContain('Server body');
		vi.mocked(workspaceContext.loadBackendCatalogSkill).mockResolvedValue(undefined);
		await expect(invokeUnlisted('nope')).rejects.toThrow('Skill "nope" not found.');
	});

	test('is registered and categorized as Core', () => {
		const isRegistered = ToolRegistry.getTools().some(t => t.toolName === ToolName.Skill);
		expect(isRegistered).toBe(true);
		expect(toolCategories[ToolName.Skill]).toBe(ToolCategory.Core);
	});
});
