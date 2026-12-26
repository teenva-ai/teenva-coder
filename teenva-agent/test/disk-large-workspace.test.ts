import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { workspaceComponentCatalog } from '../src/components-tool.ts';
import { DiskHost } from '../src/disk-host.ts';

const BINARY = Buffer.from([0, 255, 254, 128, 7]);

async function withLargeWorkspace(run: (host: DiskHost, at: (file: string) => string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(path.join(tmpdir(), 'teenva-large-'));
	const at = (file: string): string => path.join(root, file);
	try {
		await mkdir(at('a'));
		await mkdir(at('z'));
		for (let index = 0; index < 450; index++) {
			await writeFile(at(`a/f${index}.js`), `x${index}`);
		}
		await writeFile(at('z/Last.tsx'), 'export function LastCard() { return <p>hi</p>; }\n');
		await writeFile(at('z/logo.png'), BINARY);
		await writeFile(at('z/large.sql'), 'x'.repeat(2_000_001));
		await run(new DiskHost(root), at);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

describe('disk host in a large workspace', () => {
	it('lists every text file, and every path', async () => {
		await withLargeWorkspace(async (host, at) => {
			const listed = (await host.listFiles()).map(file => file.path);
			assert.equal(listed.length, 451);
			assert.ok(listed.includes(at('z/Last.tsx')));
			const paths = await host.listPaths();
			assert.equal(paths.length, 453);
			assert.ok(paths.includes(at('z/logo.png')) && paths.includes(at('z/large.sql')));
		});
	});

	it('finds a component behind the first 200 files', async () => {
		await withLargeWorkspace(async host => {
			assert.ok((await workspaceComponentCatalog(host)).some(entry => entry.name === 'LastCard'));
		});
	});

	it('restores a checkpoint without losing any file', async () => {
		await withLargeWorkspace(async (host, at) => {
			const id = await host.checkpoint();
			await host.deleteFile('a/f0.js');
			await host.writeFile('a/f449.js', 'changed by a tool');
			await host.writeFile('new.js', 'new');
			await host.writeFile('z/large.sql', 'changed by a tool');
			await writeFile(at('a/f300.js'), 'changed by a command');
			await rm(at('a/f301.js'));
			await writeFile(at('z/logo.png'), 'changed by a command');
			await host.restore(id);
			assert.equal((await host.listPaths()).length, 453);
			for (const index of [0, 300, 301, 449]) {
				assert.equal(await readFile(at(`a/f${index}.js`), 'utf8'), `x${index}`);
			}
			assert.equal(await exists(at('new.js')), false);
			assert.deepEqual(await readFile(at('z/logo.png')), BINARY);
			assert.equal((await readFile(at('z/large.sql'), 'utf8')).length, 2_000_001);
		});
	});

	it('leaves a large file alone when a command changed it, because the old content is unknown', async () => {
		await withLargeWorkspace(async (host, at) => {
			const id = await host.checkpoint();
			await writeFile(at('z/large.sql'), 'changed by a command');
			await host.restore(id);
			assert.equal(await readFile(at('z/large.sql'), 'utf8'), 'changed by a command');
		});
	});

	it('keeps checkpoints apart', async () => {
		await withLargeWorkspace(async (host, at) => {
			const first = await host.checkpoint();
			await host.writeFile('a/f1.js', 'second');
			const second = await host.checkpoint();
			await host.writeFile('a/f1.js', 'third');
			await host.restore(second);
			assert.equal(await readFile(at('a/f1.js'), 'utf8'), 'second');
			await host.restore(first);
			assert.equal(await readFile(at('a/f1.js'), 'utf8'), 'x1');
		});
	});
});
