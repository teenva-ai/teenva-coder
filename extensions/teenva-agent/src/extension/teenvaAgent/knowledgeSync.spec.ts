/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { KnowledgeBackendClient } from '../../../../../teenva-agent/src/knowledge/api.ts';
import { createKnowledgeService } from '../../../../../teenva-agent/src/knowledge/service.ts';
import { compareVersions, KnowledgeSync, MAX_PACK_BYTES, SYNC_INTERVAL_MS, validateDownloadedPack } from './knowledgeSync';

const FULL_PACK = gunzipSync(readFileSync(new URL('../../../../../teenva-agent/test/fixtures/knowledge-full-pack.json.gz', import.meta.url))).toString('utf8');
const HASH_MEMBER = /,"pack_hash":"[0-9a-f]{64}"/;

/** Change the raw text and re-seal it: remove the hash member, hash the rest, put the member back. Valid because the file is canonical. */
function reseal(text: string): string {
	const m = HASH_MEMBER.exec(text)!;
	const without = text.slice(0, m.index) + text.slice(m.index + m[0].length);
	const hash = createHash('sha256').update(without, 'utf8').digest('hex');
	return `${without.slice(0, m.index)},"pack_hash":"${hash}"${without.slice(m.index)}`;
}

function hashOf(text: string): string {
	return HASH_MEMBER.exec(text)![0].slice(',"pack_hash":"'.length, -1);
}

const version = (text: string, v: string) => reseal(text.replace(/"pack_version":"[^"]*"/, `"pack_version":"${v}"`));
const NEWER = version(FULL_PACK, '99.0.0');
const OLDER = version(FULL_PACK, '0.0.1');

interface Fake extends KnowledgeBackendClient {
	packCalls: (string | undefined)[];
	manifestCalls: number;
	state: { available: boolean; manifest: { packVersion: string; packHash: string } | undefined; pack: { etag: string; body: string } | 'not-modified' | undefined };
}

function fakeClient(): Fake {
	const state: Fake['state'] = { available: true, manifest: undefined, pack: undefined };
	const fake: Fake = {
		packCalls: [], manifestCalls: 0, state,
		available: () => state.available,
		refresh: async () => undefined,
		context: async () => undefined,
		manifest: async () => { fake.manifestCalls++; return state.manifest; },
		pack: async ifNoneMatch => { fake.packCalls.push(ifNoneMatch); return state.pack; },
		feedback: async () => undefined,
	};
	return fake;
}

function serve(client: Fake, body: string, packVersion = '99.0.0'): void {
	const hash = hashOf(body);
	client.state.manifest = { packVersion, packHash: hash };
	client.state.pack = { etag: hash, body };
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'teenva-knowledge-sync-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function setup(now = () => 1_000_000_000) {
	const service = createKnowledgeService();
	const client = fakeClient();
	const sync = new KnowledgeSync({ service, client: () => client, dir, now });
	return { service, client, sync };
}

describe('validateDownloadedPack', () => {
	test('accepts a complete, canonical pack and returns it ready to swap in', () => {
		const checked = validateDownloadedPack(NEWER, { etag: hashOf(NEWER), manifestHash: hashOf(NEWER) });
		expect(checked.ok).toBe(true);
		if (checked.ok) {
			expect(checked.packVersion).toBe('99.0.0');
			expect(checked.pack.n).toBeGreaterThan(100);
			expect(checked.pack.hasDetail()).toBe(true);
		}
	});

	test.each([
		['an empty body', '', /empty/],
		['a truncated download', NEWER.slice(0, NEWER.length - 4000), /pack_hash/],
		['altered content', NEWER.replace('"pack_version":"99.0.0"', '"pack_version":"99.0.1"'), /does not match the content/],
		['not JSON but with a hash member', `{"a":1${NEWER.match(HASH_MEMBER)![0]}}`, /does not match the content|not a knowledge pack/],
		['text with no hash', '{"rules":[]}', /no pack_hash/],
	])('rejects %s', (_name, body, reason) => {
		const checked = validateDownloadedPack(body);
		expect(checked.ok).toBe(false);
		if (!checked.ok) {
			expect(checked.reason).toMatch(reason);
		}
	});

	test('rejects a pack whose hash is not the ETag or not the manifest hash', () => {
		const a = validateDownloadedPack(NEWER, { etag: 'f'.repeat(64) });
		expect(!a.ok && a.reason).toMatch(/ETag/);
		const b = validateDownloadedPack(NEWER, { manifestHash: 'e'.repeat(64) });
		expect(!b.ok && b.reason).toMatch(/changed during/);
	});

	test('rejects a sealed pack of a newer format than this editor understands, and a pack that is not shaped like one', () => {
		const future = reseal(NEWER.replace(/"format":\d+/, '"format":99'));
		const a = validateDownloadedPack(future);
		expect(!a.ok && a.reason).toMatch(/format 99|newer/);
		const b = validateDownloadedPack(reseal(`{"a":1,"pack_hash":"${'0'.repeat(64)}"}`));
		expect(!b.ok && b.reason).toMatch(/not a knowledge pack/);
	});

	test('rejects an oversize body without parsing it', () => {
		const checked = validateDownloadedPack('x'.repeat(MAX_PACK_BYTES + 1));
		expect(!checked.ok && checked.reason).toMatch(/larger than/);
	});
});

describe('KnowledgeSync', () => {
	test('downloads a changed pack, hot swaps it, saves it atomically and sends the ETag of the active pack', async () => {
		const { service, client, sync } = setup();
		const before = service.status().packHash;
		serve(client, NEWER);
		expect(await sync.checkNow()).toBe('updated');
		expect(client.packCalls).toEqual([before]);
		const status = service.status();
		expect(status.packSource).toBe('server');
		expect(status.packVersion).toBe('99.0.0');
		expect(status.packHash).toBe(hashOf(NEWER));
		expect(status.problems).toEqual([]);
		expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([]);
		expect(service.queryLocal({ query: 'sql injection', mode: 'pull' }).rules.length).toBeGreaterThan(0);
	});

	test('the saved pack is loaded by the next session', async () => {
		const first = setup();
		serve(first.client, NEWER);
		await first.sync.checkNow();
		const second = setup();
		expect(await second.sync.loadStored()).toBe('loaded');
		expect(second.service.status().packHash).toBe(hashOf(NEWER));
		expect(second.service.status().packSource).toBe('server');
		expect(second.service.get('SEC-INJ-001')?.why).toBeTruthy();
	});

	test('does nothing when the manifest hash is the active one, and does not download', async () => {
		const { service, client, sync } = setup();
		client.state.manifest = { packVersion: '0.1.0', packHash: service.status().packHash };
		expect(await sync.checkNow()).toBe('current');
		expect(client.packCalls).toEqual([]);
	});

	test('treats a 304 as current', async () => {
		const { client, sync } = setup();
		client.state.manifest = { packVersion: '99.0.0', packHash: 'a'.repeat(64) };
		client.state.pack = 'not-modified';
		expect(await sync.checkNow()).toBe('current');
	});

	test('keeps the active pack and reports a problem when the download is damaged', async () => {
		const { service, client, sync } = setup();
		const before = service.status().packHash;
		client.state.manifest = { packVersion: '99.0.0', packHash: hashOf(NEWER) };
		client.state.pack = { etag: hashOf(NEWER), body: NEWER.slice(0, 200_000) };
		expect(await sync.checkNow()).toBe('rejected');
		expect(service.status().packHash).toBe(before);
		expect(service.status().packSource).toBe('bundled');
		expect(service.status().problems.some(p => p.startsWith('sync: server pack rejected'))).toBe(true);
		expect(readdirSync(dir).filter(name => name.includes('server-pack'))).toEqual([]);
		// a later good download clears the problem
		serve(client, NEWER);
		expect(await sync.checkNow({ force: true })).toBe('updated');
		expect(service.status().problems).toEqual([]);
	});

	test('a damaged download never replaces a good saved pack', async () => {
		const { client, sync } = setup();
		serve(client, NEWER);
		await sync.checkNow();
		const saved = readFileSync(path.join(dir, 'knowledge-server-pack.json'), 'utf8');
		const newest = version(FULL_PACK, '99.1.0');
		client.state.manifest = { packVersion: '99.1.0', packHash: hashOf(newest) };
		client.state.pack = { etag: hashOf(newest), body: newest.replace('"ids"', '"idz"') };
		expect(await sync.checkNow({ force: true })).toBe('rejected');
		expect(readFileSync(path.join(dir, 'knowledge-server-pack.json'), 'utf8')).toBe(saved);
	});

	test('is offline when the server does not answer, and tries again at once next time', async () => {
		const { service, client, sync } = setup();
		expect(await sync.checkNow()).toBe('offline');
		client.state.available = false;
		expect(await sync.checkNow()).toBe('offline');
		expect(service.status().packSource).toBe('bundled');
		client.state.available = true;
		serve(client, NEWER);
		expect(await sync.checkNow()).toBe('updated');
	});

	test('does not download a pack older than the active one', async () => {
		const { service, client, sync } = setup();
		const before = service.status().packHash;
		serve(client, OLDER, '0.0.1');
		expect(await sync.checkNow()).toBe('older');
		expect(service.status().packHash).toBe(before);
	});

	test('checks at most every six hours unless forced', async () => {
		let now = 1_000_000_000;
		const { client, sync } = setup(() => now);
		client.state.manifest = { packVersion: '0.1.0', packHash: createKnowledgeService().status().packHash };
		expect(await sync.checkNow()).toBe('current');
		expect(await sync.checkNow()).toBe('skipped-recent');
		now += SYNC_INTERVAL_MS - 1000;
		expect(await sync.checkNow()).toBe('skipped-recent');
		expect(client.manifestCalls).toBe(1);
		now += 2000;
		expect(await sync.checkNow()).toBe('current');
		expect(await sync.checkNow({ force: true })).toBe('current');
		expect(client.manifestCalls).toBe(3);
	});

	test('concurrent checks share one run', async () => {
		const { client, sync } = setup();
		serve(client, NEWER);
		const [a, b] = await Promise.all([sync.checkNow(), sync.checkNow()]);
		expect([a, b]).toEqual(['updated', 'updated']);
		expect(client.packCalls).toHaveLength(1);
	});

	test('with no backend client there is nothing to do', async () => {
		const sync = new KnowledgeSync({ service: createKnowledgeService(), client: () => undefined, dir });
		expect(await sync.checkNow()).toBe('disabled');
	});

	test('loadStored ignores a missing, corrupt or older saved pack', async () => {
		const { sync } = setup();
		expect(await sync.loadStored()).toBe('none');
		writeFileSync(path.join(dir, 'knowledge-server-pack.json'), '{ broken');
		expect(await sync.loadStored()).toBe('rejected');
		writeFileSync(path.join(dir, 'knowledge-server-pack.json'), JSON.stringify({ v: 1, pack_hash: 'x', core: { layout: 'editor' } }));
		expect(await sync.loadStored()).toBe('rejected');
		const first = setup();
		serve(first.client, OLDER, '0.0.1');
		// an old pack saved by an earlier, older server must not undercut the bundled floor
		const checked = validateDownloadedPack(OLDER);
		expect(checked.ok).toBe(true);
		writeFileSync(path.join(dir, 'knowledge-server-pack.json'), JSON.stringify({ v: 1, pack_hash: hashOf(OLDER), pack_version: '0.0.1', saved_at: 1, core: checked.ok ? checked.core : undefined, detail: {} }));
		expect(await sync.loadStored()).toBe('rejected');
		expect(first.service.status().packSource).toBe('bundled');
	});

	test('start schedules the first check and dispose cancels it', () => {
		const { sync } = setup();
		sync.start();
		sync.start();
		sync.dispose();
	});
});

describe('compareVersions', () => {
	test('compares numeric parts, not strings', () => {
		expect(compareVersions('1.10.0', '1.9.3')).toBe(1);
		expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
		expect(compareVersions('0.1', '0.1.0')).toBe(0);
		expect(compareVersions('0.0.9', '0.1.0')).toBe(-1);
		expect(compareVersions('2026.12.1', '2026.2.9')).toBe(1);
	});
});
