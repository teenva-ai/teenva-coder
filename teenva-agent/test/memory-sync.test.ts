import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { MEMORY_PATH } from '../src/memories.ts';
import { createHttpMemoryClient, mergeMemories, syncMemories, type MemorySyncClient } from '../src/memory-sync.ts';

const FILE = `/ws/${MEMORY_PATH}`;

class FakeServer implements MemorySyncClient {
	content = '';
	version = 0;
	calls: string[] = [];
	onPut?: () => void;
	get etag() {
		return this.version === 0 ? '' : `v${this.version}`;
	}
	async get() {
		this.calls.push('get');
		return { content: this.content, etag: this.etag };
	}
	async put(_repo: string, content: string, baseEtag: string) {
		this.calls.push('put');
		this.onPut?.();
		this.onPut = undefined;
		if (baseEtag !== this.etag) {
			return { ok: false as const, conflict: true as const, content: this.content, etag: this.etag };
		}
		this.content = content;
		this.version++;
		return { ok: true as const, content, etag: this.etag };
	}
}

describe('mergeMemories (6.10.B2)', () => {
	it('unions lines, dedupes by normalised text, keeps local order', () => {
		const merged = mergeMemories('# Notes\n- use tabs\n- run npm test\n', '- Run   NPM test\n- deploy with pm2\n- use tabs\n');
		assert.equal(merged, '# Notes\n- use tabs\n- run npm test\n- deploy with pm2\n');
	});

	it('places a remote-only line after its remote predecessor', () => {
		assert.equal(mergeMemories('- a\n- c\n', '- a\n- b\n- c\n'), '- a\n- b\n- c\n');
	});

	it('is idempotent and handles empty sides', () => {
		const text = '- a\n- b\n';
		assert.equal(mergeMemories(text, text), text);
		assert.equal(mergeMemories('', text), text);
		assert.equal(mergeMemories(text, ''), text);
		assert.equal(mergeMemories('', ''), '');
	});
});

describe('syncMemories (6.10.B2)', () => {
	afterEach(() => {
		delete process.env.TEENVA_MEMORY_SYNC;
	});

	it('syncs by default and stays local when opted out', async () => {
		const host = new MemoryHost('/ws');
		const server = new FakeServer();
		assert.notEqual((await syncMemories(host, server, 'repo')).status, 'disabled');
		process.env.TEENVA_MEMORY_SYNC = '0';
		const disabled = await syncMemories(host, server, 'repo');
		assert.equal(disabled.status, 'disabled');
	});

	it('pushes local memories, then a second machine pulls them and adds its own', async () => {
		const server = new FakeServer();
		const one = new MemoryHost('/ws');
		one.files.set(FILE, '- from laptop\n');
		assert.equal((await syncMemories(one, server, 'repo', { enabled: true })).status, 'synced');
		assert.equal(server.content, '- from laptop\n');
		const two = new MemoryHost('/ws');
		two.files.set(FILE, '- from desktop\n');
		const result = await syncMemories(two, server, 'repo', { enabled: true });
		assert.deepEqual([result.pulled, result.pushed], [true, true]);
		assert.equal(two.files.get(FILE), '- from laptop\n- from desktop\n');
		assert.equal(server.content, '- from laptop\n- from desktop\n');
		assert.equal((await syncMemories(two, server, 'repo', { enabled: true })).status, 'unchanged');
	});

	it('retries after a conflict with the merged server copy', async () => {
		const server = new FakeServer();
		const host = new MemoryHost('/ws');
		host.files.set(FILE, '- mine\n');
		server.onPut = () => {
			server.content = '- theirs\n';
			server.version = 5;
		};
		const result = await syncMemories(host, server, 'repo', { enabled: true });
		assert.equal(result.status, 'synced');
		assert.equal(server.content, '- theirs\n- mine\n');
		assert.equal(host.files.get(FILE), '- theirs\n- mine\n');
		assert.deepEqual(server.calls, ['get', 'put', 'put']);
	});

	it('caps the merged file at the line cap, keeping the newest', async () => {
		const server = new FakeServer();
		server.content = Array.from({ length: 150 }, (_, i) => `- remote ${i}`).join('\n') + '\n';
		server.version = 1;
		const host = new MemoryHost('/ws');
		host.files.set(FILE, Array.from({ length: 150 }, (_, i) => `- local ${i}`).join('\n') + '\n');
		const result = await syncMemories(host, server, 'repo', { enabled: true });
		assert.equal(result.lines, 200);
	});

	it('drops task-list lines before pushing durable facts', async () => {
		const server = new FakeServer();
		const host = new MemoryHost('/ws');
		host.files.set(FILE, '- the api listens on port 8787\n- [ ] ship the port\nTODO later\n');
		const result = await syncMemories(host, server, 'repo');
		assert.equal(result.status, 'synced');
		assert.equal(server.content, '- the api listens on port 8787\n');
		assert.equal(host.files.get(FILE), '- the api listens on port 8787\n');
	});

	it('keeps the local cache when the server is unreachable', async () => {
		const host = new MemoryHost('/ws');
		host.files.set(FILE, '- local only\n');
		const client: MemorySyncClient = {
			async get() {
				throw new Error('offline');
			},
			async put() {
				throw new Error('offline');
			},
		};
		const result = await syncMemories(host, client, 'repo');
		assert.equal(result.status, 'offline');
		assert.equal(host.files.get(FILE), '- local only\n');
	});
});

describe('createHttpMemoryClient', () => {
	it('speaks the endpoint contract and maps 409 to a conflict', async () => {
		const seen: Array<{ url: string; method?: string; auth?: string; body?: string }> = [];
		const client = createHttpMemoryClient({
			baseUrl: 'https://h/api/v1/',
			apiKey: 'k',
			fetchImpl: async (url, init) => {
				seen.push({ url, method: init?.method, auth: init?.headers?.Authorization, body: init?.body });
				if (init?.method === 'PUT') {
					return { status: 409, ok: false, json: async () => ({ content: 'srv\n', etag: 'e2' }) };
				}
				return { status: 200, ok: true, json: async () => ({ content: 'srv\n', etag: 'e1' }) };
			},
		});
		assert.deepEqual(await client.get('a/b'), { content: 'srv\n', etag: 'e1' });
		const put = await client.put('a/b', 'x\n', 'e1');
		assert.deepEqual(put, { ok: false, conflict: true, content: 'srv\n', etag: 'e2' });
		assert.equal(seen[0].url, 'https://h/api/v1/coder-memories?repo=a%2Fb');
		assert.equal(seen[1].body, JSON.stringify({ repo: 'a/b', content: 'x\n', base_etag: 'e1' }));
		assert.equal(seen[1].auth, 'Bearer k');
	});
});
