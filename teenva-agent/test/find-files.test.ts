import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DiskHost } from '../src/disk-host.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { executeTool } from '../src/tools.ts';
import type { TeenvaHost } from '../src/types.ts';

const FILES: Record<string, string> = {
	'logs/helpdesk.log': '04:01 ERROR ImportTimeout\n',
	'helpdesk/importer.py': 'def run(): pass\n',
	'src/ui/Button.tsx': 'export const Button = 1;\n',
	'.teenva/state.log': 'x\n',
};

async function check(host: TeenvaHost): Promise<void> {
	const search = async (input: Record<string, unknown>) => (await executeTool('search', input, { host, mode: 'agent' } as Parameters<typeof executeTool>[2])).output;
	assert.equal(await search({ query: '*.log', kind: 'files' }), 'Search: file names.\nlogs/helpdesk.log');
	assert.equal(await search({ query: 'button', kind: 'files' }), 'Search: file names.\nsrc/ui/Button.tsx');
	assert.equal(await search({ query: '*', kind: 'files', path: 'logs' }), 'Search: file names.\nlogs/helpdesk.log');
	assert.equal(await search({ query: '*.sql', kind: 'files' }), 'Search: file names.\nNo file has a matching name.');
	// The calls the model really made when it missed the log.
	assert.match(await search({ query: '*.log', glob: '*.log' }), /No matches\.\nNo file contains this text, but these files have a matching name:\nlogs\/helpdesk\.log$/);
	assert.match(await search({ query: 'import timeout', glob: 'logs/**' }), /These files were searched and do not contain the text:\nlogs\/helpdesk\.log$/);
	assert.match(await search({ query: 'zzz', glob: '*.sql' }), /No file matches the glob\.$/);
	assert.match(await search({ query: 'zzz' }), /No matches\.$/);
	assert.match(await search({ query: 'ImportTimeout' }), /helpdesk\.log:1/);
}

describe('finding files by name', () => {
	it('works in memory', async () => {
		const host = new MemoryHost('/repo');
		for (const [name, text] of Object.entries(FILES)) {
			host.files.set(`/repo/${name}`, text);
		}
		await check(host);
		for (let index = 0; index < 150; index++) {
			host.files.set(`/repo/many/f${index}.txt`, '');
		}
		const many = (await executeTool('search', { query: '*.txt', kind: 'files' }, { host, mode: 'agent' } as Parameters<typeof executeTool>[2])).output;
		assert.match(many, /\.\.\. and 50 more\. Narrow the query\.$/);
	});

	it('works on disk', async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'find-files-'));
		try {
			for (const [name, text] of Object.entries(FILES)) {
				await mkdir(path.dirname(path.join(root, name)), { recursive: true });
				await writeFile(path.join(root, name), text);
			}
			await check(new DiskHost(root));
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
