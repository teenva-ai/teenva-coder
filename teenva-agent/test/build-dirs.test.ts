import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isEmptySearch } from '../src/build-dirs.ts';
import { loadIgnoreFromFiles, shouldExcludePath } from '../src/code-index/ignore.ts';
import { DiskHost } from '../src/disk-host.ts';

async function withWorkspace(files: readonly string[] | Record<string, string>, run: (host: DiskHost, root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(path.join(tmpdir(), 'teenva-build-dirs-'));
	try {
		for (const [file, content] of Array.isArray(files) ? files.map(file => [file, 'needle'] as const) : Object.entries(files)) {
			await mkdir(path.dirname(path.join(root, file)), { recursive: true });
			await writeFile(path.join(root, file), content);
		}
		await run(new DiskHost(root), root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const found = async (host: DiskHost, input: { glob?: string; path?: string } = {}): Promise<string[]> =>
	(await host.search({ query: 'needle', ...input })).split('\n').filter(line => /:\d+: /.test(line)).map(line => line.split(':')[0]!);

describe('build folders', () => {
	const projects: Array<[string, string[], string[]]> = [
		['Next.js in a monorepo', ['apps/web/package.json', 'apps/web/app/api/orders/[id]/route.ts'], ['apps/web/.next/server/app.js', 'node_modules/next/index.js', 'apps/web/out/index.html']],
		['Rust', ['Cargo.toml', 'src/main.rs'], ['target/debug/build.d']],
		['Maven', ['pom.xml', 'src/App.java'], ['target/classes/app.properties']],
		['Gradle', ['app/build.gradle.kts', 'app/src/Main.kt'], ['app/build/generated/R.java', '.gradle/x.txt']],
		['.NET', ['Api/Api.csproj', 'Api/Program.cs'], ['Api/bin/Debug/a.json', 'Api/obj/project.assets.json']],
		['PHP', ['composer.json', 'src/a.php'], ['vendor/x/a.php']],
		['Go', ['go.mod', 'main.go'], ['vendor/x/a.go']],
		['Python', ['pyproject.toml', 'pkg/a.py'], ['build/lib/a.py', '__pycache__/a.txt', 'pkg.egg-info/SOURCES.txt', 'htmlcov/index.html']],
		['Flutter', ['pubspec.yaml', 'lib/main.dart'], ['build/app.txt', '.dart_tool/x.json']],
		['Elixir', ['mix.exs', 'lib/a.ex'], ['deps/x/a.ex', '_build/dev/a.txt']],
		['iOS', ['Podfile', 'App/a.swift'], ['Pods/x/a.swift', 'DerivedData/a.txt']],
		['CMake', ['CMakeLists.txt', 'src/a.c'], ['build/CMakeCache.txt', 'cmake-build-debug/a.txt']],
	];
	for (const [name, source, output] of projects) {
		it(`${name}: finds the source and leaves out the output`, () => withWorkspace([...source, ...output], async host => {
			assert.deepEqual((await found(host)).sort(), [...source].sort());
			assert.deepEqual((await host.listPaths()).map(file => path.relative(host.workspaceRoot, file)).sort(), [...source].sort());
		}));
	}

	it('keeps source folders that only have the name of a build folder', async () => {
		const source = ['bin/cli.js', 'package.json', 'src/build/plugin.ts', 'src/target/aim.ts', 'src/vendor/list.ts'];
		await withWorkspace(source, async host => assert.deepEqual((await found(host)).sort(), source));
		await withWorkspace({ '.gitignore': 'node_modules/\nout/\n', 'package.json': '{}', 'build/gulpfile.js': 'needle', 'out/main.js': 'needle' }, async host =>
			assert.deepEqual(await found(host), ['build/gulpfile.js'], 'the .gitignore does not name build, so it is source'));
	});

	it('understands the usual ways to write a folder in .gitignore', async () => {
		for (const line of ['build/', '/build', 'build', '**/build/', 'build/*', '[Bb]uild/', 'app/build/']) {
			const folder = line === 'app/build/' ? 'app/build' : 'build';
			await withWorkspace({ '.gitignore': `${line}\n`, [`${folder}/a.txt`]: 'needle', 'src/a.txt': 'needle' }, async host => assert.deepEqual(await found(host), ['src/a.txt'], line));
		}
		await withWorkspace({ 'app/.gitignore': 'build/\n', 'app/x/build/a.txt': 'needle', 'build/a.txt': 'needle' }, async host => assert.deepEqual(await found(host), ['build/a.txt'], 'only below its own folder'));
		await withWorkspace({ '.gitignore': 'build/\n!src/build/\n', 'src/build/a.txt': 'needle', 'build/a.txt': 'needle' }, async host => assert.deepEqual(await found(host), ['src/build/a.txt'], 'a later rule wins'));
	});

	it('leaves out caches and Python environments of any name', () => withWorkspace(
		['my-env/pyvenv.cfg', 'my-env/lib/a.py', 'odd/CACHEDIR.TAG', 'odd/a.txt', 'a.py'], async host => assert.deepEqual(await found(host), ['a.py'])));

	it('still hides nothing else that .gitignore names', () => withWorkspace(
		{ '.gitignore': '.env.local\ngenerated/\n', '.env.local': 'needle', 'generated/client.ts': 'needle' }, async host => assert.deepEqual(await found(host), ['.env.local', 'generated/client.ts'])));

	it('looks inside when the folder is asked for', () => withWorkspace(
		['package.json', 'web/.next/server/a.js', 'web/.next/dist/b.js', 'web/.next/node_modules/c.js', 'node_modules/lib/dist/index.js'], async host => {
			assert.deepEqual(await found(host, { path: 'web/.next' }), ['web/.next/dist/b.js', 'web/.next/server/a.js']);
			assert.deepEqual(await found(host, { path: 'web/.next/server' }), ['web/.next/server/a.js']);
			assert.deepEqual(await found(host, { glob: 'web/.next/**' }), ['web/.next/dist/b.js', 'web/.next/server/a.js']);
			assert.deepEqual(await found(host, { path: 'node_modules/lib' }), ['node_modules/lib/dist/index.js']);
			assert.deepEqual(await found(host, { path: 'web' }), []);
		}));

	it('says what an empty search left out', () => withWorkspace({ 'package.json': '{}', '.git/HEAD': 'x', '.next/a.js': 'needle', 'node_modules/p/i.js': 'x' }, async host => {
		const output = await host.search({ query: 'needle' });
		assert.match(output, /^No matches\.\nLeft out: \.next, node_modules \(build output or installed packages\)/);
		assert.equal(isEmptySearch(output), true);
		assert.equal(isEmptySearch('No matches.'), true);
		assert.equal(isEmptySearch('No matches.\nNot searched: 1 file(s) over 2 MB.'), false, 'a large file could hold it');
		assert.doesNotMatch(await host.search({ query: '{}' }), /Left out/, 'a search with matches stays short');
	}));

	it('undo never deletes files in a folder that was left out at the checkpoint', () => withWorkspace(
		{ '.gitignore': 'build/\n', 'build/keep.txt': 'mine', 'target/keep.txt': 'mine', 'Cargo.toml': '', 'src/a.rs': 'old' }, async (host, root) => {
			// The rules change after the checkpoint, so both folders look like source when it is restored.
			await rm(path.join(root, '.gitignore'));
			await writeFile(path.join(root, '.gitignore'), 'build/\ntarget/\n');
			const id = await host.checkpoint();
			await writeFile(path.join(root, '.gitignore'), 'other/\n');
			await rm(path.join(root, 'Cargo.toml'));
			await writeFile(path.join(root, 'src/a.rs'), 'new');
			await writeFile(path.join(root, 'src/b.rs'), 'new');
			await host.restore(id);
			assert.equal(await readFile(path.join(root, 'build/keep.txt'), 'utf8'), 'mine');
			assert.equal(await readFile(path.join(root, 'target/keep.txt'), 'utf8'), 'mine');
			assert.equal(await readFile(path.join(root, 'src/a.rs'), 'utf8'), 'old');
			await assert.rejects(access(path.join(root, 'src/b.rs')));
		}));

	it('gives the code index the same names and .gitignore patterns', () => {
		for (const file of ['a/.dart_tool/x.json', 'web/.output/a.js', '.terraform/x.tf', 'a/__pypackages__/x.py']) {
			assert.equal(shouldExcludePath(file), true, file);
		}
		const ignore = loadIgnoreFromFiles([{ path: '.gitignore', content: '**/gen/\n[Tt]mp/\n' }]);
		assert.deepEqual(['a/gen/x.ts', 'gen/x.ts', 'Tmp/x.ts', 'src/x.ts'].map(file => shouldExcludePath(file, ignore)), [true, true, true, false]);
	});
});
