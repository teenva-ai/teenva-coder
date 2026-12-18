import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildComponentCatalog } from '../src/components.ts';
import { clearComponentReuseCatalogCache, ComponentReuseGuard } from '../src/component-reuse-guard.ts';
import { ToolResultCache } from '../src/tool-cache.ts';
import { executeTool, type ToolContext } from '../src/tools.ts';
import type { TeenvaHost, ToolOutcome } from '../src/types.ts';

const BUTTON = 'export function Button({ variant }: { variant: string }) { return <button />; }\n';
const BTN = 'export const Btn = ({ variant }: { variant: string }) => <button className={variant} />;\n';

const catalog = buildComponentCatalog([
	{ path: 'src/components/ui/Button.tsx', content: BUTTON, imports: [] },
	{ path: 'src/pages/Home.tsx', content: 'export const Home = () => <Button />;', imports: ['src/components/ui/Button.tsx'] },
]);

function memoryHost(files: Record<string, string>): TeenvaHost {
	const store = new Map(Object.entries(files));
	return {
		workspaceRoot: '/ws',
		async readFile(file) {
			const key = file.replace(/^\/ws\/?/, '');
			const value = store.get(key) ?? store.get(file);
			if (value === undefined) {
				throw new Error(`missing ${file}`);
			}
			return value;
		},
		async writeFile(file, content) {
			store.set(file.replace(/^\/ws\/?/, ''), content);
		},
		async fileExists(file) {
			const key = file.replace(/^\/ws\/?/, '');
			return store.has(key) || store.has(file);
		},
		async listFiles() {
			return [...store.entries()].map(([path, content]) => ({ path, content }));
		},
		async deleteFile() { /* unused */ },
		async search() { return ''; },
		async runCommand() { return { exitCode: 0, output: '' }; },
		async checkpoint() { return 'cp'; },
		async restore() { /* unused */ },
	};
}

function ctx(host: TeenvaHost, reuse: ComponentReuseGuard): ToolContext {
	return {
		host,
		mode: 'agent',
		vision: false,
		skills: [],
		invokedSkills: new Set(),
		filesWritten: new Set(),
		filesAtStart: new Set(),
		ignoreLints: true,
		todos: [],
		subagentModels: [],
		subagents: {} as ToolContext['subagents'],
		pendingChildren: [],
		runChild: async () => '',
		runAttempt: async () => '',
		ensureCheckpoint: async () => undefined,
		cache: new ToolResultCache(),
		mcpToolNames: new Set(),
		harnessTools: true,
		componentReuse: reuse,
	};
}

describe('ComponentReuseGuard (standalone)', () => {
	it('blocks a look-alike create once, then lets the repeat through', async () => {
		delete process.env.TEENVA_COMPONENT_REUSE;
		clearComponentReuseCatalogCache();
		const guard = new ComponentReuseGuard();
		guard.catalogProvider = async () => catalog;
		const host = memoryHost({ 'src/components/ui/Button.tsx': BUTTON });
		const toolCtx = ctx(host, guard);

		const first = await executeTool('edit', { path: 'src/components/Btn.tsx', old: '', new: BTN }, toolCtx);
		assert.equal(first.success, false);
		assert.match(first.output, /Blocked once:.*creates component `Btn`/);
		assert.match(first.output, /Button at src\/components\/ui\/Button\.tsx/);

		const second = await executeTool('edit', { path: 'src/components/Btn.tsx', old: '', new: BTN }, toolCtx);
		assert.equal(second.success, true);
		assert.match(second.output, /^Created /);
		assert.equal(await host.readFile('src/components/Btn.tsx'), BTN);
	});

	it('blocks content writes that create a new component file', async () => {
		const guard = new ComponentReuseGuard();
		guard.catalogProvider = async () => catalog;
		const first = await executeTool('edit', { path: 'src/components/Btn.tsx', content: BTN }, ctx(memoryHost({}), guard));
		assert.equal(first.success, false);
		assert.match(first.output, /Blocked once/);
	});

	it('never blocks tests, stories, mocks, non-UI files, or an empty catalog', async () => {
		const guard = new ComponentReuseGuard();
		guard.catalogProvider = async () => catalog;
		const host = memoryHost({});
		const toolCtx = ctx(host, guard);
		for (const path of ['src/components/Btn.test.tsx', 'src/components/Btn.stories.tsx', 'src/__mocks__/Btn.tsx']) {
			const outcome = await executeTool('edit', { path, old: '', new: BTN }, toolCtx) as ToolOutcome;
			assert.equal(outcome.success, true, path);
		}
		assert.equal((await executeTool('edit', { path: 'README.md', content: '# Btn' }, toolCtx)).success, true);
		guard.catalogProvider = async () => [];
		assert.equal((await executeTool('edit', { path: 'src/components/Btn.tsx', old: '', new: BTN }, ctx(memoryHost({}), guard))).success, true);
	});

	it('TEENVA_COMPONENT_REUSE=0 turns the guard off', async () => {
		process.env.TEENVA_COMPONENT_REUSE = '0';
		try {
			const guard = new ComponentReuseGuard();
			guard.catalogProvider = async () => catalog;
			const outcome = await executeTool('edit', { path: 'src/components/Btn.tsx', old: '', new: BTN }, ctx(memoryHost({}), guard));
			assert.equal(outcome.success, true);
		} finally {
			delete process.env.TEENVA_COMPONENT_REUSE;
		}
	});

	it('fails open when the catalog is slow', async () => {
		const guard = new ComponentReuseGuard();
		guard.catalogProvider = () => new Promise(() => { /* never resolves */ });
		const outcome = await executeTool('edit', { path: 'src/components/Btn.tsx', old: '', new: BTN }, ctx(memoryHost({}), guard));
		assert.equal(outcome.success, true);
	});
});
