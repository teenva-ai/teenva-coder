/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const { root, files } = vi.hoisted(() => {
	const root = '/home/dev/app';
	const files = new Map<string, string>([
		[`${root}/src/components/ui/Button.tsx`, 'export function Button({ variant }: { variant: string }) { return <button className={variant} />; }\n'],
		[`${root}/src/pages/Home.tsx`, 'import { Button } from "../components/ui/Button";\nexport const Home = () => <Button variant="primary" />;\n'],
		[`${root}/src/pages/About.tsx`, 'import { Button } from "../components/ui/Button";\nexport const About = () => <Button variant="ghost" />;\n'],
		[`${root}/src/theme.css`, ':root { --color-primary: #0055ff; --space-4: 16px; }\n'],
		[`${root}/src/Bad.css`, '.x { color: #0055ff; padding: 13px; }\n'],
	]);
	return { root, files };
});

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const Uri = {
		file: (value: string) => ({ fsPath: value, path: value, toString: () => value }),
		parse: (value: string) => ({ fsPath: value, path: value, toString: () => value }),
	};
	class RelativePattern {
		constructor(public readonly base: { uri?: { fsPath: string }; fsPath?: string } | string, public readonly pattern: string) { }
	}
	const overrides = {
		...actual,
		Uri,
		RelativePattern,
		LanguageModelTextPart: actual.LanguageModelTextPart,
		LanguageModelToolResult: actual.LanguageModelToolResult,
		workspace: {
			workspaceFolders: [{ uri: Uri.file(root) }],
			getConfiguration: () => ({ get: () => true }),
			findFiles: async () => [...files.keys()].map(fsPath => Uri.file(fsPath)),
			fs: {
				readFile: async (uri: { fsPath: string }) => Buffer.from(files.get(uri.fsPath) ?? '', 'utf8'),
				stat: async (uri: { fsPath: string }) => {
					if (!files.has(uri.fsPath)) {
						throw new Error('missing');
					}
					return { type: 1, size: files.get(uri.fsPath)!.length };
				},
			},
		},
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

vi.mock('../../copilotLoopSetting', () => ({ useCopilotAgentLoop: () => true }));

import { LanguageModelTextPart } from 'vscode';
import { ToolRegistry } from '../../tools/common/toolsRegistry';
import './uiTools';
import { resetUiToolCachesForTests } from './uiTools';

async function run(name: string, input: Record<string, unknown>): Promise<string> {
	const Tool = ToolRegistry.getTools().find(tool => (tool.toolName as string) === name);
	if (!Tool) {
		throw new Error(`${name} is not registered`);
	}
	const result = await (new Tool() as unknown as { invoke(options: unknown, token: unknown): Promise<unknown> }).invoke({ input }, undefined);
	return (result as { content: unknown[] }).content.map(part => part instanceof LanguageModelTextPart ? part.value : '').join('');
}

beforeEach(() => {
	resetUiToolCachesForTests();
	delete process.env.TEENVA_UI_LINT;
	delete process.env.TEENVA_FIND_COMPONENTS;
});

afterEach(() => {
	delete process.env.TEENVA_UI_LINT;
	delete process.env.TEENVA_FIND_COMPONENTS;
});

test('find_components and ui_lint are registered', () => {
	const names = ToolRegistry.getTools().map(tool => tool.toolName as string);
	expect(names).toContain('find_components');
	expect(names).toContain('ui_lint');
});

test('find_components lists Button with importers', async () => {
	const text = await run('find_components', { query: 'Button' });
	expect(text).toMatch(/Button/);
	expect(text).toMatch(/importer/i);
});

test('ui_lint flags a raw token color and off-scale spacing', async () => {
	const text = await run('ui_lint', { path: 'src/Bad.css' });
	expect(text).toMatch(/#0055ff|color-primary/);
	expect(text).toMatch(/13px|space-4/);
});

test('env switches turn the tools off', async () => {
	process.env.TEENVA_FIND_COMPONENTS = '0';
	expect(await run('find_components', {})).toMatch(/turned off/);
	process.env.TEENVA_UI_LINT = '0';
	expect(await run('ui_lint', { text: '.x{color:#f00}' })).toMatch(/turned off/);
});

test('relative paths stay inside the workspace', async () => {
	const text = await run('ui_lint', { path: path.join('..', 'etc', 'passwd') });
	expect(text).toMatch(/outside the workspace|could not read|failed/i);
});
