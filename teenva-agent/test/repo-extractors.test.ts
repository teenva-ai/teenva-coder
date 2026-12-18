import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { composeRoute, extractApiCalls, extractEndpoints, routeMatches } from '../src/code-index/endpoints.ts';
import { extractConfig, extractEnvUsage } from '../src/code-index/config-extract.ts';
import { extractColumns } from '../src/code-index/schema-extract.ts';
import { extractPackages, isManifestPath, packageIdentity, workspaceGlobs } from '../src/code-index/manifests.ts';
import { hubFiles, importCycles, moduleMap, reachable, shortestPath } from '../src/code-index/graph.ts';
import { windowChunks } from '../src/code-index/extract.ts';
import { clearTreeCache, ensureTreeSitter, extractWithTreeSitter, treeCacheSize } from '../src/code-index/tree-sitter-ast.ts';

describe('schema extraction', () => {
	it('reads Prisma models with keys, optional fields and relations', () => {
		const columns = extractColumns('schema.prisma', 'model Post {\n  id Int @id @default(autoincrement())\n  title String\n  body String?\n  author User @relation(fields: [authorId], references: [id])\n  authorId Int\n}\n', 'prisma');
		assert.deepEqual(columns.map(column => column.column), ['id', 'title', 'body', 'authorId']);
		assert.equal(columns[0].primaryKey, true);
		assert.equal(columns[2].nullable, true);
		assert.deepEqual([columns[3].refTable, columns[3].refColumn], ['User', 'id']);
	});

	it('reads TypeORM entities', () => {
		const columns = extractColumns('order.ts', "@Entity()\nexport class Order {\n  @PrimaryGeneratedColumn() id: number;\n  @Column({ type: 'varchar', nullable: true }) note: string;\n}\n", 'typescript');
		assert.deepEqual(columns.map(column => [column.table, column.column, column.primaryKey, column.nullable]), [['Order', 'id', true, false], ['Order', 'note', false, true]]);
	});

	it('reads SQLAlchemy models with foreign keys', () => {
		const columns = extractColumns('models.py', "from sqlalchemy import Column, Integer, String, ForeignKey\nclass Item(Base):\n    __tablename__ = 'items'\n    id = Column(Integer, primary_key=True)\n    owner_id = Column(Integer, ForeignKey('users.id'), nullable=False)\n    name = Column(String(50))\n", 'python');
		assert.deepEqual(columns.map(column => column.column), ['id', 'owner_id', 'name']);
		assert.equal(columns[0].table, 'items');
		assert.deepEqual([columns[1].refTable, columns[1].refColumn, columns[1].nullable], ['users', 'id', false]);
		assert.equal(columns[2].nullable, true);
	});

	it('reads Django models', () => {
		const columns = extractColumns('models.py', "class Book(models.Model):\n    title = models.CharField(max_length=100)\n    author = models.ForeignKey('Author', on_delete=models.CASCADE)\n    note = models.TextField(null=True)\n", 'python');
		assert.equal(columns.find(column => column.column === 'author_id')?.refTable, 'Author');
		assert.equal(columns.find(column => column.column === 'note')?.nullable, true);
	});

	it('reads Alembic add_column and SQL ALTER TABLE', () => {
		const alembic = extractColumns('versions/1_add.py', "import sqlalchemy as sa\nfrom alembic import op\ndef upgrade():\n    op.add_column('users', sa.Column('age', sa.Integer(), nullable=True))\n", 'python');
		assert.deepEqual(alembic.map(column => [column.table, column.column, column.nullable]), [['users', 'age', true]]);
		const sql = extractColumns('m.sql', 'CREATE TABLE t (id INT PRIMARY KEY);\nALTER TABLE t ADD COLUMN extra TEXT NOT NULL;', 'sql');
		assert.deepEqual(sql.map(column => column.column), ['id', 'extra']);
	});
});

describe('endpoint extraction', () => {
	it('reads Express routes and mounted routers', () => {
		const endpoints = extractEndpoints('server.ts', "import { userRouter } from './users';\napp.use('/api', userRouter);\napp.get('/health', (req, res) => res.send('ok'));\nrouter.post('/items', createItem);\n", 'typescript', specifier => specifier === './users' ? 'users.ts' : '');
		assert.ok(endpoints.some(item => item.method === 'GET' && item.route === '/health' && item.handler === '(inline)' && item.handlerLine === 3));
		assert.ok(endpoints.some(item => item.method === 'POST' && item.route === '/items' && item.handler === 'createItem'));
		assert.ok(endpoints.some(item => item.method === 'MOUNT' && item.route === '/api' && item.handler === 'users.ts'));
	});

	it('reads NestJS controllers whose parameters carry decorators', () => {
		const endpoints = extractEndpoints('users.controller.ts', "@Controller('users')\nexport class UsersController {\n  @Get(':id')\n  findOne(@Param('id') id: string) {}\n  @Post()\n  create(@Body() dto: CreateUserDto): Promise<UserDto> {}\n}\n", 'typescript');
		assert.equal(endpoints.length, 2);
		assert.deepEqual([endpoints[0].method, endpoints[0].route, endpoints[0].handler], ['GET', '/users/:id', 'findOne']);
		assert.deepEqual([endpoints[1].requestModel, endpoints[1].responseModel], ['CreateUserDto', 'UserDto']);
	});

	it('reads SvelteKit route files and Flask/FastAPI decorators with models', () => {
		const kit = extractEndpoints('src/routes/api/items/[id]/+server.ts', 'export async function GET() {}\nexport const POST = async () => {};', 'typescript');
		assert.deepEqual(kit.map(item => [item.method, item.route]), [['GET', '/api/items/{id}'], ['POST', '/api/items/{id}']]);
		const python = extractEndpoints('app.py', "@app.post('/things', response_model=ThingOut)\nasync def make(body: ThingIn):\n    pass\n", 'python');
		assert.deepEqual([python[0].method, python[0].route, python[0].handler, python[0].responseModel, python[0].requestModel], ['POST', '/things', 'make', 'ThingOut', 'ThingIn']);
	});

	it('composes prefixes and matches frontend calls to routes', () => {
		assert.equal(composeRoute('/{id}', ['/api', '/users']), '/api/users/{id}');
		assert.equal(routeMatches('/users/{id}', '/users/42'), true);
		assert.equal(routeMatches('/users/:id', '/users/${id}'), true);
		assert.equal(routeMatches('/users/{id}', '/other'), false);
		const calls = extractApiCalls("fetch('/api/items');\naxios.post(`/api/users/${id}`, body);\napi.get('/v2/ping')");
		assert.deepEqual(calls.map(call => `${call.method} ${call.path}`).sort(), ['GET /api/items', 'GET /v2/ping', 'POST /api/users/${id}']);
	});
});

describe('config, env and manifest extraction', () => {
	it('parses tsconfig, docker-compose, CI workflows and pyproject scripts into symbols', () => {
		assert.ok(extractConfig('tsconfig.json', '{"compilerOptions":{"strict":true,"paths":{"@/*":["src/*"]}}}').symbols.some(symbol => symbol.name === 'tsconfig:paths @/*'));
		const compose = extractConfig('docker-compose.yml', 'services:\n  web:\n    image: node:20\n  db:\n    image: postgres:16\n').symbols.map(symbol => symbol.name);
		assert.deepEqual(compose, ['service:web', 'service:db']);
		const ci = extractConfig('.github/workflows/ci.yml', 'name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n').symbols.map(symbol => symbol.name);
		assert.deepEqual(ci, ['workflow:CI', 'job:test']);
		assert.deepEqual(extractConfig('pyproject.toml', '[project.scripts]\nserve = "app.main:run"\n').symbols.map(symbol => symbol.name), ['script:serve']);
	});

	it('finds environment reads across languages by name only', () => {
		const names = extractEnvUsage("const a = process.env.FOO_KEY;\nconst b = import.meta.env.VITE_URL;\nx = os.environ['PY_KEY']\ny = os.getenv(\"OTHER\")\nz = env::var(\"RUST_KEY\")\nos.Getenv(\"GO_KEY\")").map(ref => ref.name);
		assert.deepEqual(names, ['FOO_KEY', 'VITE_URL', 'PY_KEY', 'OTHER', 'RUST_KEY', 'GO_KEY']);
	});

	it('reads package manifests of several ecosystems', () => {
		assert.equal(isManifestPath('apps/web/package.json'), true);
		assert.equal(isManifestPath('src/package.ts'), false);
		const pyproject = extractPackages('pyproject.toml', '[project]\nname="x"\ndependencies=["requests>=2", "pydantic"]\n[project.optional-dependencies]\ndev=["pytest"]\n');
		assert.deepEqual(pyproject.map(item => [item.name, item.version, item.kind]), [['requests', '>=2', 'runtime'], ['pydantic', '', 'runtime'], ['pytest', '', 'optional']]);
		const cargo = extractPackages('Cargo.toml', '[package]\nname="x"\n[dependencies]\nserde = "1.0"\ntokio = { version = "1", features = ["full"] }\n[dev-dependencies]\ncriterion = "0.5"\n');
		assert.deepEqual(cargo.map(item => [item.name, item.version, item.kind]), [['serde', '1.0', 'runtime'], ['tokio', '1', 'runtime'], ['criterion', '0.5', 'dev']]);
		assert.deepEqual(workspaceGlobs('{"workspaces":["packages/*"]}'), ['packages/*']);
		assert.deepEqual(packageIdentity('{"name":"@a/b","main":"dist/i.js"}'), { name: '@a/b', entry: 'dist/i.js' });
	});
});

describe('graph algorithms', () => {
	const edges = [
		{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' },
		{ from: 'x', to: 'c' }, { from: 'y', to: 'c' }, { from: 'z', to: 'x' },
	];

	it('walks dependents with depth and truncation, and finds shortest paths', () => {
		assert.deepEqual(reachable(edges, 'c', 1, true).reached.map(item => item.path).sort(), ['b', 'x', 'y']);
		assert.deepEqual(reachable(edges, 'c', 2, true, 100).reached.map(item => [item.path, item.distance]).find(item => item[0] === 'z'), ['z', 2]);
		assert.equal(reachable(edges, 'c', 3, true, 2).truncated, true);
		assert.deepEqual(shortestPath(edges, 'z', 'b'), ['z', 'x', 'c', 'a', 'b']);
		assert.equal(shortestPath(edges, 'b', 'z'), undefined);
	});

	it('reports cycles, hubs and module clusters', () => {
		const cycles = importCycles(edges);
		assert.equal(cycles.length, 1);
		assert.deepEqual([...cycles[0]].sort(), ['a', 'b', 'c']);
		assert.equal(hubFiles(edges, 1)[0].path, 'c');
		const map = moduleMap(['src/core/a.ts', 'src/core/b.ts', 'src/api/c.ts', 'readme.md'], [{ from: 'src/api/c.ts', to: 'src/core/a.ts' }]);
		assert.deepEqual(map.modules[0], { name: 'src/core', fileCount: 2 });
		assert.deepEqual(map.edges, [{ from: 'src/api', to: 'src/core', count: 1 }]);
	});
});

describe('chunking and incremental parsing', () => {
	it('chunks a large file in windows instead of cutting it at the head', () => {
		const big = Array.from({ length: 4_000 }, (_, index) => `const value${index} = ${index};`).join('\n');
		const chunks = windowChunks('big.js', big, false);
		assert.ok(chunks.length > 2);
		assert.ok(chunks.at(-1)?.text.includes('value3999'), 'the tail of the file is indexed');
		assert.deepEqual(windowChunks('small.js', 'const a = 1;', false), []);
	});

	it('re-parses incrementally and skips chunks that contain syntax errors', async () => {
		await ensureTreeSitter();
		clearTreeCache();
		const first = await extractWithTreeSitter('a.ts', 'export function a() { return 1; }\nexport function b() { return 2; }\n');
		assert.ok(first?.symbols.some(symbol => symbol.name === 'a'));
		const sizeAfterFirst = treeCacheSize();
		const second = await extractWithTreeSitter('a.ts', 'export function a() { return 1; }\nexport function b() { return 22; }\n');
		assert.ok(second?.symbols.some(symbol => symbol.name === 'b'));
		assert.equal(treeCacheSize(), sizeAfterFirst, 'the same file reuses its cached tree');
		const broken = await extractWithTreeSitter('a.ts', 'export function a() { return 1; }\nexport function b( { return ((( ;\nexport function c() { return 3; }\n');
		assert.ok(broken?.symbols.some(symbol => symbol.name === 'a'));
		assert.ok(broken?.chunks.every(chunk => !chunk.text.includes('b( { return')), 'a chunk with ERROR nodes is not indexed');
	});
});
