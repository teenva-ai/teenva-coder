import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractIntelligence } from '../src/code-index/intelligence.ts';
import { CodeIndexStore } from '../src/code-index/store.ts';
import {
	buildComponentCatalog,
	catalogFromIndex,
	componentReuseEnabled,
	componentSignature,
	componentSymbols,
	extractComponents,
	filterCatalog,
	findSimilarComponents,
	formatComponentCatalog,
	isReuseExemptPath,
	nameSimilarity,
	newComponentFromWrite,
	reuseNudge,
	type CatalogEntry,
} from '../src/components.ts';
import { findComponentsTool } from '../src/components-tool.ts';
import { TOOL_DEFINITIONS, definitionsNamed, toolSwitchOn } from '../src/tool-definitions.ts';
import type { TeenvaHost } from '../src/types.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REACT = `import React, { forwardRef, memo } from 'react';

interface BaseProps { id: string }
interface ButtonProps extends BaseProps {
	variant?: 'primary' | 'ghost';
	onClick(): void;
	size: number;
}

export function Button({ variant, size = 1, ...rest }: ButtonProps) {
	return <button className={variant}>{size}</button>;
}

export const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
	<div>{title}{children}</div>
);

type InputProps = { label: string; value?: string };
export const Input = forwardRef<HTMLInputElement, InputProps>(({ label, value }, ref) => {
	return <label>{label}<input ref={ref} value={value} /></label>;
});

const Memoed = memo(function Memoed(props: { a: number }) { return <i>{props.a}</i>; });
export default Memoed;

export const Alias = memo(Button);

function Row(props) { return <tr>{props.cells}{props.onPick}</tr>; }

export function useThing() { return <div />; }
export function Helper() { return 42; }
export const withAuth = (C) => (props) => <C {...props} />;
export type Foo = { a: string };
export function ParseThing(text: string) { return text.length < 3 ? text : text; }
`;

describe('extractComponents: React', () => {
	const found = extractComponents('src/components/ui/Button.tsx', REACT);
	const byName = new Map(found.map(item => [item.name, item]));

	it('finds function, arrow, forwardRef and memo components', () => {
		assert.deepEqual([...byName.keys()].sort(), ['Button', 'Card', 'Input', 'Memoed', 'Row']);
		assert.ok(found.every(item => item.kind === 'component' && item.framework === 'react'));
	});

	it('reads props from destructuring and local interfaces, including extends', () => {
		assert.deepEqual(byName.get('Button')!.props, ['variant', 'size', 'id', 'onClick']);
		assert.deepEqual(byName.get('Card')!.props, ['title', 'children']);
		assert.deepEqual(byName.get('Input')!.props, ['label', 'value']);
	});

	it('reads props.x accesses when the parameter is not destructured', () => {
		assert.deepEqual(byName.get('Row')!.props, ['cells', 'onPick']);
		assert.deepEqual(byName.get('Memoed')!.props, ['a']);
	});

	it('records lines and export status', () => {
		assert.equal(byName.get('Button')!.line, 10);
		assert.equal(byName.get('Button')!.exported, true);
		assert.equal(byName.get('Row')!.exported, false);
		assert.equal(byName.get('Memoed')!.exported, true, 'export default Memoed');
	});

	it('rejects hooks, HOCs, PascalCase helpers without JSX, aliases and types', () => {
		for (const name of ['useThing', 'Helper', 'withAuth', 'Foo', 'ParseThing', 'Alias']) {
			assert.equal(byName.has(name), false, name);
		}
	});

	it('does not read non-UI files', () => {
		assert.deepEqual(extractComponents('src/util.ts', 'export function Foo() { return <div/>; }'), []);
		assert.deepEqual(extractComponents('a.tsx', ''), []);
	});

	it('names an anonymous default export after the file', () => {
		const items = extractComponents('src/components/Badge.tsx', 'export default function ({ tone }: { tone: string }) { return <b>{tone}</b>; }');
		assert.equal(items[0]?.name, 'Badge');
		assert.deepEqual(items[0]?.props, ['tone']);
	});

	it('marks solid components', () => {
		const items = extractComponents('Counter.tsx', `import { createSignal } from 'solid-js';\nexport function Counter(props) { return <b>{props.start}</b>; }`);
		assert.equal(items[0]?.framework, 'solid');
		assert.deepEqual(items[0]?.props, ['start']);
	});

	it('stays bounded on huge or hostile input', () => {
		const many = Array.from({ length: 200 }, (_, i) => `export const C${i} = () => <div />;`).join('\n');
		assert.ok(extractComponents('big.tsx', many).length <= 40);
		assert.deepEqual(extractComponents('x.tsx', 'export const A = ({ '.repeat(500)), []);
	});
});

describe('extractComponents: Svelte, Vue, Angular', () => {
	it('svelte export let and $props runes, file name as component name', () => {
		const legacy = extractComponents('src/lib/tag-chip.svelte', '<script lang="ts">\n export let label; export let kind = "a";\n</script>\n<b>{label}</b>');
		assert.deepEqual(legacy.map(item => [item.name, item.framework, ...item.props]), [['TagChip', 'svelte', 'label', 'kind']]);
		const runes = extractComponents('Tag.svelte', '<script lang="ts">\n interface P { a: string; b?: number }\n let { a, b = 1, ...rest }: P = $props();\n</script>');
		assert.deepEqual(runes[0]?.props, ['a', 'b']);
		assert.deepEqual(extractComponents('src/routes/+page.svelte', '<script>export let data;</script>'), []);
	});

	it('vue defineProps (type, array, object), props option, name option and file name', () => {
		const typed = extractComponents('MyBox.vue', '<script setup lang="ts">\nconst props = defineProps<{ title: string; open?: boolean }>()\n</script>');
		assert.deepEqual([typed[0]?.name, typed[0]?.props], ['MyBox', ['title', 'open']]);
		const array = extractComponents('b.vue', "<script setup>\ndefineProps(['x','y'])\n</script>");
		assert.deepEqual(array[0]?.props, ['x', 'y']);
		const object = extractComponents('Obj.vue', '<script setup>\ndefineProps({ size: Number, tone: { type: String, default: "a" } })\n</script>');
		assert.deepEqual(object[0]?.props, ['size', 'tone']);
		const option = extractComponents('MyBox.vue', "<script>\nexport default { name: 'fancy-box', props: { size: Number, tone: { type: String } } }\n</script>");
		assert.deepEqual([option[0]?.name, option[0]?.props], ['FancyBox', ['size', 'tone']]);
		assert.equal(extractComponents('src/components/Panel/index.vue', '<script setup></script>')[0]?.name, 'Panel');
	});

	it('angular selector and inputs', () => {
		const items = extractComponents('btn.component.ts', "@Component({ selector: 'app-btn', template: '' })\nexport class BtnComponent {\n @Input() label: string;\n @Input('v') variant = 'a';\n size = input<number>();\n @Output() clicked = new EventEmitter();\n}");
		assert.equal(items[0]?.name, 'BtnComponent');
		assert.equal(items[0]?.framework, 'angular');
		assert.equal(items[0]?.selector, 'app-btn');
		assert.deepEqual(items[0]?.props, ['label', 'v', 'size', 'clicked']);
		assert.deepEqual(extractComponents('plain.ts', 'export class Foo {}'), []);
	});
});

describe('component catalog', () => {
	const files = [
		{ path: 'src/components/ui/Button.tsx', content: 'export function Button({ variant }: { variant: string }) { return <button />; }' },
		{ path: 'src/components/Hero.tsx', content: 'export const Hero = ({ title }) => <h1>{title}</h1>;' },
		{ path: 'src/components/Lonely.tsx', content: 'export const Lonely = () => <i />;' },
		{ path: 'src/pages/A.tsx', content: 'export const A = () => <Button />;', imports: ['src/components/ui/Button.tsx', 'src/components/Hero.tsx'] },
		{ path: 'src/pages/B.tsx', content: 'export const B = () => <Button />;', imports: ['src/components/ui/Button', 'src/components/Hero.tsx'] },
		{ path: 'src/pages/C.tsx', content: 'export const C = () => <Button />;', imports: ['src/components/ui/Button/index.ts', 'src/components/Hero.tsx'] },
	];
	const catalog = buildComponentCatalog(files);
	const entry = (name: string) => catalog.find(item => item.name === name)!;

	it('counts distinct importers across extensions and index files', () => {
		assert.equal(entry('Button').importers, 3);
		assert.equal(entry('Hero').importers, 3);
		assert.equal(entry('Lonely').importers, 0);
	});

	it('flags shared by directory or by 3 importers and ranks by importers', () => {
		assert.equal(entry('Button').shared, true);
		assert.equal(entry('Hero').shared, true);
		assert.equal(entry('Lonely').shared, false);
		assert.equal(catalog[catalog.length - 1]?.name === 'Lonely' || catalog.findIndex(i => i.name === 'Lonely') > catalog.findIndex(i => i.name === 'Hero'), true);
	});

	it('a directory alone makes a component shared', () => {
		const solo = buildComponentCatalog([{ path: 'components/common/Pill.tsx', content: 'export const Pill = () => <i />;' }]);
		assert.equal(solo[0]?.shared, true);
		assert.equal(solo[0]?.importers, 0);
	});

	it('does not count a file importing itself, and skips unexported helpers when something is exported', () => {
		const items = buildComponentCatalog([{ path: 'a/X.tsx', content: 'export const X = () => <b />;\nconst Y = () => <i />;', imports: ['a/X.tsx'] }]);
		assert.deepEqual(items.map(item => [item.name, item.importers]), [['X', 0]]);
	});

	it('filters by query, prop and dir', () => {
		assert.deepEqual(filterCatalog(catalog, { query: 'butt' }).map(item => item.name), ['Button']);
		assert.deepEqual(filterCatalog(catalog, { query: 'title' }).map(item => item.name), ['Hero']);
		assert.deepEqual(filterCatalog(catalog, { dir: 'components/ui' }).map(item => item.name), ['Button']);
		assert.deepEqual(filterCatalog(catalog, { query: 'zzz' }), []);
	});

	it('formats name, path:line, props and importers', () => {
		const text = formatComponentCatalog(filterCatalog(catalog, { query: 'Button' }));
		assert.match(text, /^1 component, most imported first:/);
		assert.match(text, /Button \[shared\]  src\/components\/ui\/Button\.tsx:1  props: variant  importers: 3  \(react\)/);
		assert.equal(formatComponentCatalog([]), 'No components found.');
		assert.match(formatComponentCatalog(catalog, { limit: 1 }), /…\d+ more/);
	});
});

describe('similarity', () => {
	const entry = (name: string, props: string[] = [], extra: Partial<CatalogEntry> = {}): CatalogEntry => ({ name, path: `components/ui/${name}.tsx`, line: 1, framework: 'react', props, exported: true, importers: 4, shared: true, ...extra });

	it('name similarity table', () => {
		const yes: Array<[string, string]> = [['Btn', 'Button'], ['Modal', 'Dialog'], ['Dropdown', 'Select'], ['Input', 'TextField'], ['Card', 'Panel'], ['button', 'Button'], ['PrimaryBtn', 'PrimaryButton'], ['Button', 'Button']];
		for (const [a, b] of yes) {
			assert.ok(nameSimilarity(a, b) >= 0.8, `${a}~${b}=${nameSimilarity(a, b)}`);
		}
		const no: Array<[string, string]> = [['Table', 'Tab'], ['Button', 'Card'], ['Header', 'Footer'], ['Sidebar', 'Select']];
		for (const [a, b] of no) {
			assert.ok(nameSimilarity(a, b) < 0.5, `${a}~${b}=${nameSimilarity(a, b)}`);
		}
		const group = nameSimilarity('ButtonGroup', 'Button');
		assert.ok(group > 0.4 && group < 0.8, `ButtonGroup~Button=${group}`);
	});

	it('Btn finds Button, ButtonGroup and Table stay below the threshold', () => {
		const catalog = [entry('Button', ['variant', 'size']), entry('Tab'), entry('Card')];
		const hits = findSimilarComponents('Btn', ['variant'], catalog);
		assert.deepEqual(hits.map(hit => hit.name), ['Button']);
		assert.match(hits[0]!.reason, /same name after normalising/);
		assert.match(hits[0]!.reason, /props shared/);
		assert.deepEqual(findSimilarComponents('ButtonGroup', ['variant', 'size'], [entry('Button', ['variant', 'size'])]), []);
		assert.deepEqual(findSimilarComponents('Table', [], catalog), []);
	});

	it('ranks by score, caps at the limit and carries path, props and importers', () => {
		const catalog = [entry('Dialog', ['open']), entry('Modal', ['open', 'onClose'], { importers: 9 }), entry('ModalBody'), entry('Popup')];
		const hits = findSimilarComponents('Modal', ['open', 'onClose'], catalog, { limit: 2 });
		assert.equal(hits.length, 2);
		assert.equal(hits[0]?.name, 'Modal');
		assert.equal(hits[0]?.importers, 9);
		assert.equal(hits[0]?.path, 'components/ui/Modal.tsx');
		assert.ok(hits[0]!.score >= hits[1]!.score);
	});
});

describe('reuse nudge', () => {
	const catalog = buildComponentCatalog([
		{ path: 'src/components/ui/Button.tsx', content: 'export function Button({ variant }: { variant: string }) { return <button />; }', imports: [] },
	]);

	it('blocks a look-alike new component with candidates and the retry hint', () => {
		const text = reuseNudge('src/components/Btn.tsx', 'export const Btn = ({ variant }) => <button>{variant}</button>;', catalog);
		assert.ok(text);
		assert.match(text!, /^Blocked once:/);
		assert.match(text!, /Button at src\/components\/ui\/Button\.tsx:1 \(props: variant;/);
		assert.match(text!, /repeat the same create/);
	});

	it('says nothing for unrelated names, empty catalogs, tests, stories, mocks and non-UI files', () => {
		assert.equal(reuseNudge('src/components/Chart.tsx', 'export const Chart = () => <svg />;', catalog), undefined);
		assert.equal(reuseNudge('src/components/Btn.tsx', 'export const Btn = () => <button />;', []), undefined);
		for (const file of ['src/components/Btn.test.tsx', 'src/components/Btn.stories.tsx', 'src/__mocks__/Btn.tsx', 'src/components/Btn.spec.tsx']) {
			assert.equal(reuseNudge(file, 'export const Btn = () => <button />;', catalog), undefined, file);
			assert.equal(isReuseExemptPath(file), true, file);
		}
		assert.equal(reuseNudge('src/components/btn.ts', 'export const Btn = () => 1;', catalog), undefined);
	});

	it('does not match the file itself (an overwrite)', () => {
		assert.equal(reuseNudge('src/components/ui/Button.tsx', 'export function Button() { return <b />; }', catalog), undefined);
	});

	it('uses the PascalCase file name in a component directory when the body defines nothing yet', () => {
		assert.equal(newComponentFromWrite('src/components/Btn.tsx', '// todo')?.name, 'Btn');
		assert.equal(newComponentFromWrite('src/lib/btn.tsx', '// todo'), undefined);
		assert.equal(newComponentFromWrite('src/utils/Helper.tsx', '// todo'), undefined);
	});

	it('is off with TEENVA_COMPONENT_REUSE=0', () => {
		assert.equal(componentReuseEnabled({ TEENVA_COMPONENT_REUSE: '0' }), false);
		assert.equal(componentReuseEnabled({ TEENVA_COMPONENT_REUSE: 'off' }), false);
		assert.equal(componentReuseEnabled({}), true);
		const before = process.env.TEENVA_COMPONENT_REUSE;
		process.env.TEENVA_COMPONENT_REUSE = '0';
		try {
			assert.equal(reuseNudge('src/components/Btn.tsx', 'export const Btn = () => <button />;', catalog), undefined);
		} finally {
			if (before === undefined) {
				delete process.env.TEENVA_COMPONENT_REUSE;
			} else {
				process.env.TEENVA_COMPONENT_REUSE = before;
			}
		}
	});
});

function host(files: Record<string, string>): TeenvaHost {
	return {
		workspaceRoot: '/ws',
		listFiles: async () => Object.entries(files).map(([filePath, content]) => ({ path: `/ws/${filePath}`, content })),
	} as unknown as TeenvaHost;
}

describe('find_components tool', () => {
	const files = {
		'src/components/ui/Button.tsx': 'export function Button({ variant, size }: { variant: string; size: number }) { return <button />; }',
		'src/components/Card.tsx': 'export const Card = ({ title }) => <div>{title}</div>;',
		'src/pages/Home.tsx': "import { Button } from '../components/ui/Button';\nimport { Card } from '@/components/Card';\nexport const Home = () => <Button />;",
		'src/pages/About.tsx': "import { Button } from '@/components/ui/Button';\nexport const About = () => <Button />;",
		'src/pages/Pricing.tsx': "import { Button } from '../components/ui/Button.tsx';\nexport const Pricing = () => <Button />;",
		'node_modules/lib/Foo.tsx': 'export const Foo = () => <i />;',
	};

	it('lists components with path:line, props and importer counts (relative and alias imports)', async () => {
		const outcome = await findComponentsTool({}, host(files));
		assert.equal(outcome.success, true);
		assert.match(outcome.output, /Button \[shared\]  src\/components\/ui\/Button\.tsx:1  props: variant, size  importers: 3/);
		assert.match(outcome.output, /Card  src\/components\/Card\.tsx:1  props: title  importers: 1/);
		assert.doesNotMatch(outcome.output, /Foo/);
		assert.ok(outcome.output.indexOf('Button') < outcome.output.indexOf('Card'));
	});

	it('filters by query and dir and honours the limit', async () => {
		assert.match((await findComponentsTool({ query: 'card' }, host(files))).output, /^1 component/);
		assert.match((await findComponentsTool({ dir: 'components/ui' }, host(files))).output, /^1 component/);
		assert.equal((await findComponentsTool({ query: 'nothing-like-this' }, host(files))).output, 'No components found.');
		assert.match((await findComponentsTool({ limit: 1 }, host(files))).output, /…\d+ more/);
	});

	it('says so when the workspace has none', async () => {
		assert.match((await findComponentsTool({}, host({ 'a.py': 'x = 1' }))).output, /^No components found\./);
	});

	it('is a read-side tool definition with a switch', () => {
		const definition = TOOL_DEFINITIONS.find(tool => tool.name === 'find_components');
		assert.ok(definition);
		assert.match(definition!.description, /^Read-only\./);
		assert.equal(toolSwitchOn('find_components', {}), true);
		assert.equal(toolSwitchOn('find_components', { TEENVA_FIND_COMPONENTS: '0' }), false);
		assert.equal(definitionsNamed(['find_components']).length, process.env.TEENVA_FIND_COMPONENTS === '0' ? 0 : 1);
	});
});

describe('code index hook', () => {
	it('adds component symbols with the contract signature', () => {
		const extras = extractIntelligence('src/components/ui/Button.tsx', REACT, 'typescript', []);
		const symbols = extras.extraSymbols.filter(symbol => symbol.kind === 'component');
		const button = symbols.find(symbol => symbol.name === 'Button');
		assert.ok(button);
		assert.equal(button!.signature, 'props=variant,size,id,onClick; framework=react');
		assert.equal(button!.startLine, 10);
		assert.equal(button!.exported, true);
		assert.equal(componentSignature({ props: [], framework: 'vue' }), 'props=; framework=vue');
	});

	it('TEENVA_COMPONENT_INDEX=0 skips them', () => {
		assert.deepEqual(componentSymbols('a/B.tsx', 'export const B = () => <i />;', { TEENVA_COMPONENT_INDEX: '0' }), []);
		assert.equal(componentSymbols('a/B.tsx', 'export const B = () => <i />;', {}).length, 1);
	});

	it('catalogFromIndex ranks by importers from the stored import rows', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'teenva-components-'));
		const store = new CodeIndexStore(path.join(dir, 'code.sqlite'));
		try {
			const known = new Set(['src/ui/Button.tsx', 'src/ui/Card.tsx', 'src/a.tsx', 'src/b.tsx']);
			store.upsertFile('src/ui/Button.tsx', 'export function Button({ variant }: { variant: string }) { return <button />; }');
			store.upsertFile('src/ui/Card.tsx', 'export const Card = ({ title }) => <div>{title}</div>;');
			for (const name of ['a', 'b']) {
				store.upsertExtracted({
					path: `src/${name}.tsx`,
					contentHash: name,
					language: 'typescript',
					size: 10,
					symbols: [],
					chunks: [],
					imports: [{ imported: './ui/Button', resolved: 'src/ui/Button.tsx', kind: 'import', startLine: 1 }],
					refs: [],
				} as never);
			}
			assert.equal(known.size, 4);
			const catalog = catalogFromIndex(store.intel);
			assert.deepEqual(catalog.map(item => [item.name, item.importers, item.shared]), [['Button', 2, true], ['Card', 0, true]]);
			assert.deepEqual(catalog[0]?.props, ['variant']);
		} finally {
			store.close();
		}
	});
});
