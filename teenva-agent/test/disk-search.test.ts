import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';

async function withWorkspace(files: Record<string, string | Buffer>, run: (host: DiskHost) => Promise<void>): Promise<void> {
	const root = await mkdtemp(path.join(tmpdir(), 'teenva-disk-search-'));
	try {
		for (const [file, content] of Object.entries(files)) {
			await mkdir(path.dirname(path.join(root, file)), { recursive: true });
			await writeFile(path.join(root, file), content);
		}
		await run(new DiskHost(root));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

describe('disk search', () => {
	it('searches every file of a large workspace', async () => {
		const files = Object.fromEntries(Array.from({ length: 450 }, (_, index) => [`a/f${index}.js`, 'x']));
		await withWorkspace({ ...files, 'z/last.js': 'const needle = 1;' }, async host => {
			assert.equal(await host.search({ query: 'needle' }), 'z/last.js:1: const needle = 1;');
			assert.equal(await host.search({ query: 'needle', glob: 'z/**' }), 'z/last.js:1: const needle = 1;');
			assert.equal(await host.search({ query: 'absent' }), 'No matches.');
		});
	});

	it('says when there are more matches than it shows', async () => {
		await withWorkspace({ 'full.js': 'needle\n'.repeat(80), 'other/more.js': 'needle\n'.repeat(5) }, async host => {
			const all = await host.search({ query: 'needle' });
			assert.equal(all.split('\n').filter(line => line.includes('needle')).length, 80);
			assert.match(all, /Only the first 80 matches are shown and there are more/);
			assert.doesNotMatch(await host.search({ query: 'needle', path: 'full.js' }), /Only the first/, 'exactly 80 matches are complete');
			assert.doesNotMatch(await host.search({ query: 'needle', path: 'other' }), /Only the first/);
		});
	});

	it('limits a search to a file, a folder or a part of a path', async () => {
		await withWorkspace({ 'src/ui/a.js': 'needle', 'src/b.js': 'needle', 'lib/ui/c.js': 'needle' }, async host => {
			const found = async (scope: string): Promise<string[]> => (await host.search({ query: 'needle', path: scope })).split('\n').map(line => line.split(':')[0]!);
			assert.deepEqual(await found('src/b.js'), ['src/b.js']);
			assert.deepEqual(await found('src'), ['src/b.js', 'src/ui/a.js']);
			assert.deepEqual(await found('.'), ['lib/ui/c.js', 'src/b.js', 'src/ui/a.js']);
			assert.deepEqual(await found('ui/'), ['lib/ui/c.js', 'src/ui/a.js']);
			assert.deepEqual(await found('../outside'), ['No matches.']);
		});
	});

	it('skips dependencies and binary files, reports large ones and shortens long lines', async () => {
		await withWorkspace({
			'node_modules/p/index.js': 'needle', '.venv/lib/m.py': 'needle', '.teenva/sessions/s.jsonl': 'needle',
			'data.bin': Buffer.from([110, 0, ...Buffer.from('needle')]), 'dump.sql': `${'x'.repeat(2_000_001)}needle`,
			'app.min.js': `${'a'.repeat(5_000)}needle${'b'.repeat(5_000)}`, '.teenva/rules.md': 'needle',
		}, async host => {
			const lines = (await host.search({ query: 'needle' })).split('\n');
			assert.deepEqual(lines.map(line => line.split(':')[0]), ['.teenva/rules.md', 'app.min.js', 'Not searched']);
			assert.ok(lines[1]!.includes('needle') && lines[1]!.length < 500);
			assert.match(lines[2]!, /1 file\(s\) over 2 MB/);
		});
	});
});
