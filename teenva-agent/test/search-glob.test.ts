import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';
import { MemoryHost } from '../src/memory-host.ts';
import type { TeenvaHost } from '../src/types.ts';

const FILES = ['package.json', 'app/x.py', 'src/a.js', 'src/ui/b.js', 'src/ui/c.json', 'test/a.test.js'];
const JS = ['src/a.js', 'src/ui/b.js', 'test/a.test.js'];
const CASES: Array<[string | undefined, string[]]> = [
	[undefined, FILES],
	['*', FILES],
	['**/*', FILES],
	['*.js', JS],
	['**/*.js', JS],
	['src/**', ['src/a.js', 'src/ui/b.js', 'src/ui/c.json']],
	['src/**/*.js', ['src/a.js', 'src/ui/b.js']],
	['src/*.js', ['src/a.js']],
	['./src/*.js', ['src/a.js']],
	['src/ui', ['src/ui/b.js', 'src/ui/c.json']],
	['src/ui/', ['src/ui/b.js', 'src/ui/c.json']],
	['*test*', ['test/a.test.js']],
	['package.json', ['package.json']],
	['*.{js,json}', ['package.json', 'src/a.js', 'src/ui/b.js', 'src/ui/c.json', 'test/a.test.js']],
	['*.ts', []],
];

async function checkSearch(host: TeenvaHost): Promise<void> {
	const root = host.workspaceRoot;
	for (const [glob, expected] of [...CASES, [`${root}/src/*.js`, ['src/a.js']] as [string, string[]]]) {
		const output = await host.search({ query: 'needle', glob });
		const found = output.split('\n').filter(line => line.includes('needle')).map(line => line.replace(`${root}/`, '').split(':')[0]!);
		assert.deepEqual(found.sort(), [...expected].sort(), `glob ${glob}`);
	}
}

describe('search glob', () => {
	it('selects the right files in the in-memory host', async () => {
		const host = new MemoryHost('/repo');
		for (const file of FILES) {
			host.files.set(`/repo/${file}`, 'needle');
		}
		await checkSearch(host);
	});

	it('selects the right files on disk', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'teenva-search-glob-'));
		try {
			for (const file of FILES) {
				await mkdir(path.dirname(path.join(root, file)), { recursive: true });
				await writeFile(path.join(root, file), 'needle');
			}
			await checkSearch(new DiskHost(root));
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
