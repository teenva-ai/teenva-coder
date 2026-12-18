/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = { reuse: true as boolean | undefined };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		Uri: { parse: (value: string) => ({ toString: () => value, fsPath: value, path: value }), file: (value: string) => ({ toString: () => value, fsPath: value, path: value }) },
		workspace: {
			workspaceFolders: [{ uri: { fsPath: '/home/dev/app' } }],
			fs: { readFile: async () => { throw new Error('missing'); }, stat: async () => ({}) },
			getConfiguration: () => ({
				get: (key: string) => (key === 'teenva.agent.guards.componentReuse' ? state.reuse : undefined),
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { buildComponentCatalog } from '../../../../../teenva-agent/src/components.ts';
import { createCodingAgentTurn, setComponentCatalogProviderForTests } from './codingAgentLoopPolicy';

const catalog = buildComponentCatalog([
	{ path: 'src/components/ui/Button.tsx', content: 'export function Button({ variant, size }: { variant: string; size: number }) { return <button />; }', imports: [] },
	{ path: 'src/pages/Home.tsx', content: 'export const Home = () => <Button />;', imports: ['src/components/ui/Button.tsx'] },
]);

const BTN = 'export const Btn = ({ variant }: { variant: string }) => <button className={variant} />;\n';
const create = (id: string, filePath: string, content = BTN) => ({ id, name: 'create_file', arguments: JSON.stringify({ filePath, content }), isEdit: true });
const REUSE_BLOCK = /Blocked once: .*creates component `Btn`/;

let providerCalls = 0;

beforeEach(() => {
	state.reuse = true;
	providerCalls = 0;
	delete process.env.TEENVA_COMPONENT_REUSE;
	setComponentCatalogProviderForTests(async () => { providerCalls++; return catalog; });
});

afterEach(() => {
	setComponentCatalogProviderForTests(undefined);
	delete process.env.TEENVA_COMPONENT_REUSE;
});

const turn = () => createCodingAgentTurn('reuse-spec', '/home/dev/app', () => { });

test('a look-alike component is blocked once with the candidates, then the same create passes', async () => {
	const t = turn();
	const first = await t.decideToolCall(create('c1', '/home/dev/app/src/components/Btn.tsx'));
	expect(first.blockMessage).toMatch(REUSE_BLOCK);
	expect(first.blockMessage).toContain('Button at src/components/ui/Button.tsx:1');
	expect(first.blockMessage).toContain('props: variant, size');
	expect(first.blockMessage).toContain('1 importer');
	expect(first.surface).toBe(true);
	const second = await t.decideToolCall(create('c2', '/home/dev/app/src/components/Btn.tsx'));
	expect(second.blockMessage ?? '').not.toMatch(REUSE_BLOCK);
});

test('an apply_patch that adds the file is checked too', async () => {
	const patch = '*** Begin Patch\n*** Add File: src/components/Btn.tsx\n+export const Btn = ({ variant }) => <button className={variant} />;\n*** End Patch';
	const decision = await turn().decideToolCall({ id: 'p1', name: 'apply_patch', arguments: JSON.stringify({ input: patch, explanation: 'add' }), isEdit: true });
	expect(decision.blockMessage).toMatch(REUSE_BLOCK);
});

test('tests, stories and mocks are never blocked', async () => {
	const t = turn();
	for (const file of ['src/components/Btn.test.tsx', 'src/components/Btn.stories.tsx', 'src/__mocks__/Btn.tsx']) {
		const decision = await t.decideToolCall(create(file, `/home/dev/app/${file}`));
		expect(decision.blockMessage ?? '').not.toMatch(REUSE_BLOCK);
	}
	expect(providerCalls).toBe(0);
});

test('unrelated components, non-component files and an empty catalog pass', async () => {
	const t = turn();
	expect((await t.decideToolCall(create('a', '/home/dev/app/src/components/Chart.tsx', 'export const Chart = () => <svg />;'))).blockMessage ?? '').not.toMatch(/Blocked once: .*creates component/);
	expect((await t.decideToolCall(create('b', '/home/dev/app/README.md', '# Btn'))).blockMessage ?? '').not.toMatch(/creates component/);
	setComponentCatalogProviderForTests(async () => []);
	expect((await turn().decideToolCall(create('c', '/home/dev/app/src/components/Btn.tsx'))).blockMessage ?? '').not.toMatch(REUSE_BLOCK);
});

test('the setting and TEENVA_COMPONENT_REUSE=0 turn the guard off', async () => {
	state.reuse = false;
	expect((await turn().decideToolCall(create('s', '/home/dev/app/src/components/Btn.tsx'))).blockMessage ?? '').not.toMatch(REUSE_BLOCK);
	state.reuse = true;
	process.env.TEENVA_COMPONENT_REUSE = '0';
	expect((await turn().decideToolCall(create('e', '/home/dev/app/src/components/Btn.tsx'))).blockMessage ?? '').not.toMatch(REUSE_BLOCK);
	delete process.env.TEENVA_COMPONENT_REUSE;
	expect((await turn().decideToolCall(create('on', '/home/dev/app/src/components/Btn.tsx'))).blockMessage).toMatch(REUSE_BLOCK);
});

test('a failing catalog source never blocks the tool', async () => {
	setComponentCatalogProviderForTests(async () => { throw new Error('index unavailable'); });
	expect((await turn().decideToolCall(create('f', '/home/dev/app/src/components/Btn.tsx'))).blockMessage ?? '').not.toMatch(REUSE_BLOCK);
});
