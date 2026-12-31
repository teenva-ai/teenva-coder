import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	buildRepoMap,
	configureEmbedder,
	ensureTreeSitter,
	formatArchitecture,
	localArchitectureSummary,
	parseArchitectureSummary,
	pickArchitectureSummary,
	formatEndpoints,
	formatOutline,
	generatedReason,
	introspectSqlite,
	codeIndexDbPath,
	normalizeSymbolKind,
	shouldExcludePath,
	type AliasResolver,
} from '../src/index.ts';
import { CODE_INDEX_DDL } from '../src/code-index/schema.ts';
import { emptyAliasResolver, resolveJvmImport, resolveWithAliases, workspacePackageAliases } from '../src/code-index/resolve-aliases.ts';

configureEmbedder({ enabled: false });

function withStore<T>(run: (store: CodeIndexStore, root: string) => Promise<T> | T): Promise<T> {
	const root = mkdtempSync(path.join(tmpdir(), 'teenva-repo-intel-'));
	const store = CodeIndexStore.openWorkspace(root);
	return Promise.resolve(run(store, root)).finally(() => {
		store.close();
		rmSync(root, { recursive: true, force: true });
	});
}

describe('repository intelligence: symbols', () => {
	it('keeps signature, doc, parent and export flag, and answers outline and definition queries', async () => {
		await ensureTreeSitter();
		await withStore(async store => {
			await store.upsertFileAsync('src/users.ts', [
				'/** Creates a user and returns its id. */',
				'export function createUser(name: string, age: number): number {',
				'  return name.length + age;',
				'}',
				'export class UserService {',
				'  /** Looks a user up. */',
				'  find(id: number): string { return String(id); }',
				'}',
				'function helper() { return 1; }',
			].join('\n'));
			await store.upsertFileAsync('src/routes.ts', [
				"import { createUser } from './users';",
				'export function register() {',
				"  return createUser('a', 3);",
				'}',
			].join('\n'));
			const outline = store.intel.outline('src/users.ts');
			const create = outline.find(symbol => symbol.name === 'createUser');
			assert.ok(create, 'createUser is in the outline');
			assert.match(create.signature, /createUser\(name: string, age: number\)/);
			assert.match(create.doc, /Creates a user/);
			assert.equal(create.exported, true);
			assert.equal(outline.find(symbol => symbol.name === 'helper')?.exported, false);
			assert.equal(outline.find(symbol => symbol.name === 'find')?.parent, 'UserService');
			assert.match(formatOutline('src/users.ts', outline), /createUser/);

			const defs = store.intel.definitions('createUser', 'src/routes.ts');
			assert.equal(defs[0]?.path, 'src/users.ts');

			const refs = store.intel.references('createUser', 'src/routes.ts');
			assert.ok(refs.references.some(ref => ref.path === 'src/routes.ts' && ref.inScope));

			const callers = store.intel.callers('createUser', 'src/routes.ts');
			assert.ok(callers.some(caller => caller.caller === 'register' && caller.path === 'src/routes.ts'), JSON.stringify(callers));
			const callees = store.intel.callees('register', 'src/routes.ts');
			assert.ok(callees.some(callee => callee.name === 'createUser'), JSON.stringify(callees));
		});
	});

	it('normalizes symbol kinds for the server', () => {
		assert.equal(normalizeSymbolKind('function_declaration'), 'function');
		assert.equal(normalizeSymbolKind('method_definition'), 'method');
		assert.equal(normalizeSymbolKind('class_declaration'), 'class');
		assert.equal(normalizeSymbolKind('interface_declaration'), 'interface');
		assert.equal(normalizeSymbolKind('endpoint'), 'endpoint');
		assert.equal(normalizeSymbolKind('ci-job'), 'config-key');
		assert.equal(normalizeSymbolKind('k8s-resource'), 'config-key');
		assert.equal(normalizeSymbolKind(''), 'symbol');
	});

	it('migrates a schema 3 database and re-extracts its files', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-migrate-'));
		try {
			const dbDir = path.join(root, '.teenva', 'index');
			mkdirSync(dbDir, { recursive: true });
			const old = new DatabaseSync(path.join(dbDir, 'code.sqlite'));
			old.exec(CODE_INDEX_DDL.replace(/\tparent TEXT NOT NULL DEFAULT '',\n\tsignature TEXT NOT NULL DEFAULT '',\n\tdoc TEXT NOT NULL DEFAULT '',\n\texported INTEGER NOT NULL DEFAULT 0\n/, '\tdummy INTEGER NOT NULL DEFAULT 0\n').replace('end_line INTEGER NOT NULL,', 'end_line INTEGER NOT NULL,'));
			old.exec("INSERT INTO meta(key, value) VALUES ('schema_version', '3')");
			old.exec("INSERT INTO files(path, content_hash) VALUES ('a.ts', 'oldhash')");
			old.close();
			const store = CodeIndexStore.openWorkspace(root);
			try {
				assert.equal(store.getContentHash('a.ts'), '', 'an old hash is blanked so the file is re-extracted');
				const columns = (new DatabaseSync(codeIndexDbPath(root)).prepare('PRAGMA table_info(symbols)').all() as Array<{ name: string }>).map(row => row.name);
				assert.equal(codeIndexDbPath(root).includes(`${path.sep}.teenva${path.sep}`), false);
				for (const column of ['parent', 'signature', 'doc', 'exported']) {
					assert.ok(columns.includes(column), `${column} column exists`);
				}
			} finally {
				store.close();
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('repository intelligence: generated files', () => {
	it('detects generated and minified files', () => {
		assert.ok(generatedReason('a.min.js', 'x'));
		assert.ok(generatedReason('dist/app.js.map', '{}'));
		assert.ok(generatedReason('x.ts', '// Code generated by protoc. DO NOT EDIT.\nexport const a = 1;'));
		assert.ok(generatedReason('bundle.js', 'a'.repeat(30_000)));
		assert.ok(generatedReason('data.json', `[${'1,'.repeat(200_000)}0]`));
		assert.equal(generatedReason('src/a.ts', '// This module handles the generated files list\nexport const a = 1;'), undefined);
		assert.equal(shouldExcludePath('src/__snapshots__/a.test.ts.snap'), true);
		assert.equal(shouldExcludePath('src/a.ts'), false);
	});

	it('does not index a generated file and drops rows from an earlier hand-written version', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('src/a.ts', 'export function real() { return 1; }');
			assert.equal(store.fileCount(), 1);
			const skipped = await store.upsertFileAsync('src/a.ts', '// @generated\nexport function real() { return 1; }');
			assert.ok(skipped.skipped);
			assert.equal(store.fileCount(), 0);
			assert.equal(store.intel.outline('src/a.ts').length, 0);
		});
	});
});

describe('repository intelligence: import graph', () => {
	it('computes dependents, paths, cycles, hubs and architecture, and marks re-exports and dynamic imports', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('src/core/util.ts', 'export const util = 1;');
			await store.upsertFileAsync('src/core/index.ts', "export * from './util';");
			await store.upsertFileAsync('src/api/handler.ts', "import { util } from '../core';\nexport const handler = util;");
			await store.upsertFileAsync('src/api/lazy.ts', "export async function load() { return import('./handler'); }");
			await store.upsertFileAsync('src/web/page.ts', "import { handler } from '../api/handler';\nexport const page = handler;");
			await store.upsertFileAsync('src/a.ts', "import './b';");
			await store.upsertFileAsync('src/b.ts', "import './a';");
			store.reresolveImports();

			const dependents = store.intel.dependentsOf('src/core/util.ts', 4).reached.map(item => item.path);
			assert.deepEqual(dependents.slice(0, 1), ['src/core/index.ts']);
			assert.ok(dependents.includes('src/api/handler.ts'));
			assert.ok(dependents.includes('src/web/page.ts'));
			assert.deepEqual(store.intel.dependencyPath('src/web/page.ts', 'src/core/util.ts'), ['src/web/page.ts', 'src/api/handler.ts', 'src/core/index.ts', 'src/core/util.ts']);
			assert.deepEqual(store.intel.barrelTargets('src/core/index.ts'), ['src/core/util.ts']);
			const lazy = store.intel.dependenciesOf('src/api/lazy.ts').reached.map(item => item.path);
			assert.deepEqual(lazy, ['src/api/handler.ts']);

			const architecture = store.intel.architecture();
			assert.ok(architecture.cycles.some(cycle => cycle.includes('src/a.ts') && cycle.includes('src/b.ts')));
			assert.ok(architecture.modules.some(module => module.name === 'src/core'));
			assert.match(formatArchitecture(architecture), /Circular imports/);
		});
	});

	it('re-resolves imports when a missing target is created', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('src/main.ts', "import { x } from './later';");
			assert.equal(store.intel.dependenciesOf('src/main.ts').reached.length, 0);
			await store.upsertFileAsync('src/later.ts', 'export const x = 1;');
			const touched = store.reresolveImports();
			assert.deepEqual(touched, ['src/main.ts']);
			assert.deepEqual(store.intel.dependenciesOf('src/main.ts').reached.map(item => item.path), ['src/later.ts']);
			store.removeFile('src/later.ts');
			assert.deepEqual(store.reresolveImports(), ['src/main.ts']);
		});
	});

	it('resolves Java and Kotlin packages to files and monorepo packages and nested tsconfig aliases', () => {
		const known = new Set([
			'app/src/main/java/com/acme/billing/Invoice.java',
			'app/src/main/kotlin/com/acme/util/Money.kt',
			'packages/ui/src/index.ts',
			'packages/ui/src/button.ts',
			'apps/web/src/lib/store.ts',
			'apps/web/src/main.ts',
		]);
		assert.equal(resolveJvmImport('app/src/main/java/com/acme/Main.java', 'com.acme.billing.Invoice', known), 'app/src/main/java/com/acme/billing/Invoice.java');
		assert.equal(resolveJvmImport('app/src/main/java/com/acme/Main.java', 'com.acme.util.Money.Companion.of', known), 'app/src/main/kotlin/com/acme/util/Money.kt');
		assert.equal(resolveJvmImport('app/src/main/java/com/acme/Main.java', 'java.util.List', known), '');
		const resolver: AliasResolver = {
			...emptyAliasResolver(),
			aliases: [
				...workspacePackageAliases([{ dir: 'packages/ui', name: '@acme/ui', entry: 'dist/index.js' }]),
				{ pattern: '$lib/*', targets: ['apps/web/src/lib/*'], scope: 'apps/web' },
			],
		};
		assert.equal(resolveWithAliases('apps/web/src/main.ts', '@acme/ui', known, resolver), 'packages/ui/src/index.ts');
		assert.equal(resolveWithAliases('apps/web/src/main.ts', '@acme/ui/button', known, resolver), 'packages/ui/src/button.ts');
		assert.equal(resolveWithAliases('apps/web/src/main.ts', '$lib/store', known, resolver), 'apps/web/src/lib/store.ts');
		assert.equal(resolveWithAliases('other/main.ts', '$lib/store', known, resolver), '', 'a scoped alias does not leak outside its directory');
	});

	it('loads workspace packages and nested tsconfig from disk', async () => {
		await withStore(async (store, root) => {
			mkdirSync(path.join(root, 'packages', 'ui', 'src'), { recursive: true });
			mkdirSync(path.join(root, 'apps', 'web', 'src'), { recursive: true });
			writeFileSync(path.join(root, 'packages', 'ui', 'package.json'), JSON.stringify({ name: '@acme/ui', main: 'dist/index.js' }));
			writeFileSync(path.join(root, 'apps', 'web', 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }));
			const files = ['packages/ui/package.json', 'packages/ui/src/index.ts', 'apps/web/tsconfig.json', 'apps/web/src/main.ts', 'apps/web/src/util.ts'];
			store.refreshAliases(files);
			await store.upsertFileAsync('packages/ui/src/index.ts', 'export const ui = 1;');
			await store.upsertFileAsync('apps/web/src/util.ts', 'export const util = 1;');
			await store.upsertFileAsync('apps/web/src/main.ts', "import { ui } from '@acme/ui';\nimport { util } from '@/util';");
			const deps = store.intel.dependenciesOf('apps/web/src/main.ts').reached.map(item => item.path).sort();
			assert.deepEqual(deps, ['apps/web/src/util.ts', 'packages/ui/src/index.ts']);
		});
	});
});

describe('repository intelligence: endpoints, schema, packages, env', () => {
	it('composes FastAPI router prefixes and links frontend calls to the endpoint', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('app/main.py', [
				'from fastapi import FastAPI',
				'from app.routers import users',
				'app = FastAPI()',
				"app.include_router(users.router, prefix='/api/v1')",
			].join('\n'));
			await store.upsertFileAsync('app/routers/users.py', [
				'from fastapi import APIRouter',
				"router = APIRouter(prefix='/users')",
				'',
				"@router.get('/{user_id}', response_model=UserOut)",
				'async def get_user(user_id: int):',
				'    return {}',
				'',
				"@router.post('/')",
				'async def create_user(body: UserCreate):',
				'    return {}',
			].join('\n'));
			await store.upsertFileAsync('web/api.ts', "export const load = (id) => fetch(`/api/v1/users/${id}`);");
			store.reresolveImports();
			const endpoints = store.intel.endpoints();
			const get = endpoints.find(item => item.method === 'GET');
			assert.ok(get, JSON.stringify(endpoints));
			assert.equal(get.route, '/api/v1/users/{user_id}');
			assert.equal(get.handler, 'get_user');
			assert.equal(get.responseModel, 'UserOut');
			assert.ok(get.handlerLine > 0);
			const post = endpoints.find(item => item.method === 'POST');
			assert.equal(post?.requestModel, 'UserCreate');
			assert.equal(store.intel.endpoints({ method: 'post' }).length, 1);
			assert.equal(store.intel.endpoints({ pathContains: 'nothing' }).length, 0);
			const callers = store.intel.apiCallers(get.route, 'GET');
			assert.ok(callers.some(call => call.path === 'web/api.ts'), JSON.stringify(callers));
			assert.match(formatEndpoints(endpoints, new Map([[`GET ${get.route}`, callers]])), /called from web\/api\.ts/);
		});
	});

	it('indexes columns with types, keys and foreign keys', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('db/schema.sql', [
				'CREATE TABLE users (',
				'  id INTEGER PRIMARY KEY,',
				'  email TEXT NOT NULL,',
				'  bio TEXT',
				');',
				'CREATE TABLE posts (',
				'  id INTEGER PRIMARY KEY,',
				'  author_id INTEGER NOT NULL REFERENCES users(id),',
				'  title TEXT NOT NULL',
				');',
				'ALTER TABLE users ADD COLUMN created_at TIMESTAMP;',
			].join('\n'));
			const users = store.intel.dbSchema('users')[0];
			assert.ok(users);
			assert.deepEqual(users.columns.map(column => column.name), ['id', 'email', 'bio', 'created_at']);
			assert.equal(users.columns.find(column => column.name === 'id')?.primaryKey, true);
			assert.equal(users.columns.find(column => column.name === 'email')?.nullable, false);
			assert.equal(users.columns.find(column => column.name === 'bio')?.nullable, true);
			const posts = store.intel.dbSchema('posts')[0];
			assert.deepEqual(posts?.columns.find(column => column.name === 'author_id')?.references, { table: 'users', column: 'id' });
		});
	});

	it('reads dependencies from manifests', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('package.json', JSON.stringify({ name: 'app', dependencies: { react: '^18.2.0' }, devDependencies: { vitest: '^1.0.0' } }));
			await store.upsertFileAsync('requirements.txt', 'fastapi==0.110.0\nuvicorn>=0.29\n# comment\n');
			await store.upsertFileAsync('go.mod', 'module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n)\n');
			const packages = store.intel.packages();
			const find = (name: string) => packages.find(item => item.name === name);
			assert.deepEqual([find('react')?.version, find('react')?.kind, find('react')?.ecosystem], ['^18.2.0', 'runtime', 'npm']);
			assert.equal(find('vitest')?.kind, 'dev');
			assert.equal(find('fastapi')?.ecosystem, 'pypi');
			assert.equal(find('github.com/gin-gonic/gin')?.ecosystem, 'go');
		});
	});

	it('maps environment variables from code to the env file that defines them', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('.env.example', 'DATABASE_URL=postgres://user:secret@host/db\nPORT=3000\n');
			await store.upsertFileAsync('src/config.ts', 'export const url = process.env.DATABASE_URL;\nexport const key = process.env.API_KEY;');
			await store.upsertFileAsync('app/settings.py', "import os\nPORT = os.environ['PORT']\n");
			const usage = store.intel.envUsage();
			const database = usage.defined.find(item => item.key === 'DATABASE_URL');
			assert.deepEqual(database?.definedIn, ['.env.example']);
			assert.deepEqual(database?.usedIn, ['src/config.ts']);
			assert.deepEqual(usage.defined.find(item => item.key === 'PORT')?.usedIn, ['app/settings.py']);
			assert.deepEqual(usage.undefinedKeys.map(item => item.key), ['API_KEY']);
			const text = JSON.stringify(store.intel.outline('.env.example'));
			assert.ok(!text.includes('secret'), 'values are never indexed');
		});
	});
});

describe('repository intelligence: ranking, export, sqlite, repo map', () => {
	it('boosts modified files and their import neighbours', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('src/alpha.ts', 'export function renderWidget() { return 1; }');
			await store.upsertFileAsync('src/beta.ts', 'export function renderWidget() { return 2; }');
			const before = store.query('renderWidget', 4).hits.filter(hit => hit.symbol === 'renderWidget');
			assert.equal(before.length, 2);
			store.setModifiedPaths(['src/beta.ts']);
			const after = store.query('renderWidget', 4).hits.filter(hit => hit.symbol === 'renderWidget');
			assert.equal(after[0]?.path, 'src/beta.ts');
		});
	});

	it('exports an indexed file back into an upsert payload', async () => {
		await withStore(async store => {
			await store.upsertFileAsync('src/x.ts', "import { y } from './y';\nexport function x() { return y; }");
			await store.upsertFileAsync('src/y.ts', 'export const y = 1;');
			const exported = store.exportFile('src/x.ts');
			assert.ok(exported);
			assert.equal(exported.contentHash, store.getContentHash('src/x.ts'));
			assert.ok(exported.symbols.some(symbol => symbol.name === 'x' && symbol.exported));
			assert.ok(exported.imports.some(item => item.imported === './y'));
			assert.equal(store.fileHashes().size, 2);
			assert.equal(store.exportFile('missing.ts'), undefined);
		});
	});

	it('introspects a SQLite database read-only', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-sqlite-'));
		try {
			const file = path.join(root, 'app.db');
			const db = new DatabaseSync(file);
			db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id)); CREATE INDEX b_a ON b(a_id); INSERT INTO a(name) VALUES (\'secret-row\');');
			db.close();
			const tables = introspectSqlite(file);
			assert.deepEqual(tables.map(table => table.table), ['a', 'b']);
			assert.deepEqual(tables[1].columns.find(column => column.name === 'a_id')?.references, { table: 'a', column: 'id' });
			assert.ok(JSON.stringify(tables).indexOf('secret-row') < 0);
			assert.throws(() => introspectSqlite(path.join(root, 'nope', 'x.db')));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('states a partial scan in the repo map and prefers import-graph architecture', () => {
		const map = buildRepoMap({
			directories: [],
			files: ['src/a.ts', 'src/b.ts'],
			manifests: [],
			lockfiles: [],
			scan: { found: 40_001, indexed: 40_000, cap: 40_000, truncated: true },
			graph: {
				modules: [{ name: 'src/core', fileCount: 9 }, { name: 'src/api', fileCount: 4 }],
				moduleEdges: [{ from: 'src/api', to: 'src/core', count: 7 }],
				entrypoints: ['src/main.ts'],
				hubs: [{ path: 'src/core/util.ts', importers: 12 }],
				cycles: [['src/a.ts', 'src/b.ts', 'src/a.ts']],
			},
		});
		assert.match(map, /PARTIAL SCAN/);
		assert.match(map, /src\/api\/ — 4 files → src\/core \(7\)/);
		assert.match(map, /Hub files \(most imported\): src\/core\/util\.ts \(12\)/);
		assert.match(map, /Circular imports: src\/a\.ts → src\/b\.ts → src\/a\.ts/);
		const full = buildRepoMap({ directories: [], files: ['src/a.ts'], manifests: [], lockfiles: [], scan: { found: 1, indexed: 1, cap: 40_000, truncated: false } });
		assert.ok(!full.includes('PARTIAL SCAN'));
	});

	it('writes a local architecture summary with no model, and prefers the server text when there is one', () => {
		const facts = {
			modules: [{ name: 'src/core', fileCount: 9 }, { name: 'src/api', fileCount: 4 }],
			moduleEdges: [{ from: 'src/api', to: 'src/core', count: 7 }],
			layers: ['src/api', 'src/core'],
			entrypoints: ['src/main.ts'],
			hubs: [{ path: 'src/core/util.ts', importers: 12 }],
			cycles: [['src/a.ts', 'src/b.ts', 'src/a.ts']],
		};
		const local = localArchitectureSummary(facts);
		assert.match(local, /2 modules; the largest are src\/core \(9 files\), src\/api \(4 files\)/);
		assert.match(local, /src\/api sits on top .* down to src\/core/);
		assert.match(local, /Execution starts at src\/main\.ts/);
		assert.match(local, /1 circular import, for example src\/a\.ts -> src\/b\.ts/);
		assert.equal(localArchitectureSummary({ ...facts, modules: [], cycles: [] }), '');
		assert.match(localArchitectureSummary({ ...facts, cycles: [] }), /no circular imports/);
		assert.deepEqual(pickArchitectureSummary(facts, undefined), { text: local, source: 'local' });
		assert.deepEqual(pickArchitectureSummary(facts, '  The model wrote this.  '), { text: 'The model wrote this.', source: 'server' });
		const info = { fileCount: 13, ...facts, moduleEdges: facts.moduleEdges };
		assert.match(formatArchitecture(info), /Summary \(derived from the import graph\): The code is split/);
		assert.match(formatArchitecture({ ...info, summary: 'Server prose.' }), /Summary \(written by the Teenva model\): Server prose\./);
	});

	it('puts the summary in the repo map: server text when present, derived text otherwise', () => {
		const graph = {
			modules: [{ name: 'src/core', fileCount: 9 }, { name: 'src/api', fileCount: 4 }],
			moduleEdges: [{ from: 'src/api', to: 'src/core', count: 7 }],
			entrypoints: ['src/main.ts'],
			hubs: [],
			cycles: [],
		};
		const base = { directories: [], files: ['src/a.ts'], manifests: [], lockfiles: [] };
		assert.match(buildRepoMap({ ...base, graph }), /- Summary \(derived from the import graph\): The code is split/);
		const served = buildRepoMap({ ...base, graph: { ...graph, summary: 'A small API over a core library.' } });
		assert.match(served, /- Summary: A small API over a core library\./);
		assert.ok(!served.includes('derived from the import graph'));
	});

	it('reads the backend reply and ignores replies with no usable summary', () => {
		assert.deepEqual(
			parseArchitectureSummary(JSON.stringify({ summary: ' Text. ', summary_status: 'generated', summary_hash: 'abc' })),
			{ summary: 'Text.', status: 'generated', hash: 'abc' },
		);
		assert.equal(parseArchitectureSummary(JSON.stringify({ summary: 'Old.', summary_status: 'stale' }))?.status, 'stale');
		assert.equal(parseArchitectureSummary(JSON.stringify({ summary: null, summary_status: 'unavailable' })), undefined);
		assert.equal(parseArchitectureSummary(JSON.stringify({ summary: 'x', summary_status: 'none' })), undefined);
		assert.equal(parseArchitectureSummary('not json'), undefined);
	});
});
