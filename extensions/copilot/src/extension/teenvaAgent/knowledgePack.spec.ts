/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import YAML from 'yaml';
import { BackendBoost } from '../../../../../teenva-agent/src/backend-boost.ts';
import { getKnowledgeService, setKnowledgeService } from '../../../../../teenva-agent/src/knowledge/service.ts';
import {
	debounce, ensureKnowledgeDetail, ensureKnowledgePack, knowledgeBackendClient, LAYER_RELOAD_DEBOUNCE_MS, readKnowledgeLayerSources, resetKnowledgePackForTests,
	resetWorkspaceStackCache, useKnowledgeBoost, userKnowledgeDir, workspaceKnowledgeStack,
} from './knowledgePack';

beforeEach(() => {
	setKnowledgeService(undefined);
	resetKnowledgePackForTests();
	resetWorkspaceStackCache();
});

afterEach(() => {
	vi.useRealTimers();
	setKnowledgeService(undefined);
});

describe('bundled pack in the extension', () => {
	test('is handed to the agent core once and answers', async () => {
		const service = await ensureKnowledgePack();
		expect(await ensureKnowledgePack()).toBe(service);
		expect(service).toBe(getKnowledgeService());
		expect(service.hasPack()).toBe(true);
		const status = service.status();
		expect(status.packSource).toBe('bundled');
		expect(status.activeRules).toBeGreaterThan(300);
		expect(status.problems).toEqual([]);
	});

	test('the long fields are loaded on demand', async () => {
		const service = await ensureKnowledgePack();
		await ensureKnowledgeDetail();
		expect(service.get('SEC-INJ-001')?.why).toBeTruthy();
	});

	test('with no workspace the stack is empty, not an error', async () => {
		expect(await workspaceKnowledgeStack()).toEqual({ languages: [], frameworks: [], domains: [] });
		expect((await workspaceKnowledgeStack({ languages: ['go'] })).languages).toEqual(['go']);
	});
});

describe('backend wiring', () => {
	test('useKnowledgeBoost creates a client once per boost and removes it again', async () => {
		await ensureKnowledgePack();
		const boost = new BackendBoost(async () => undefined);
		useKnowledgeBoost(boost);
		const client = knowledgeBackendClient();
		expect(client).toBeDefined();
		useKnowledgeBoost(boost);
		expect(knowledgeBackendClient()).toBe(client);
		useKnowledgeBoost(undefined);
		expect(knowledgeBackendClient()).toBeUndefined();
		expect(getKnowledgeService().status().backend).toBe('unavailable');
	});
});

describe('layer files', () => {
	let home: string;
	let previousHome: string | undefined;

	beforeEach(() => {
		home = mkdtempSync(path.join(tmpdir(), 'teenva-knowledge-home-'));
		previousHome = process.env.HOME;
		process.env.HOME = home;
	});

	afterEach(() => {
		process.env.HOME = previousHome;
		rmSync(home, { recursive: true, force: true });
	});

	test('reads yaml and json files of the user folder, sorted, and ignores other files', async () => {
		const dir = userKnowledgeDir();
		expect(dir).toBe(path.join(home, '.teenva', 'knowledge'));
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'b.yaml'), 'rules: []');
		writeFileSync(path.join(dir, 'a.json'), '{"rules":[]}');
		writeFileSync(path.join(dir, 'notes.md'), '# no');
		const sources = await readKnowledgeLayerSources();
		expect(sources.map(s => [s.layer, s.file])).toEqual([['user', '~/.teenva/knowledge/a.json'], ['user', '~/.teenva/knowledge/b.yaml']]);
	});

	test('a missing folder is no layer, and an oversize file is reported instead of read', async () => {
		expect(await readKnowledgeLayerSources()).toEqual([]);
		const dir = userKnowledgeDir();
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'huge.json'), 'x'.repeat(600 * 1024));
		const [only] = await readKnowledgeLayerSources();
		expect(only.problem).toMatch(/larger than 512 KB/);
		expect(only.text).toBe('');
	});

	test('rules from YAML files reach the service through the host parser', async () => {
		const service = await ensureKnowledgePack();
		service.setYamlParser(text => YAML.parse(text));
		const dir = userKnowledgeDir();
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'house.yaml'), [
			'rules:',
			'  - id: USR-API-001',
			'    title: House retry helper',
			'    rule: Every call that frobnicates widgets must go through retryWithBackoff().',
			'    level: must',
			'    severity: warn',
			'    concern: team.frobnication',
			'    triggers: [frobnicate widgets]',
			'disable: [DS-PAT-015]',
		].join('\n'));
		service.setLayerProvider(readKnowledgeLayerSources);
		await service.reloadLayers();
		expect(service.status().layers.user).toBe(1);
		expect(service.status().problems).toEqual([]);
		expect(service.queryLocal({ query: 'frobnicate widgets', mode: 'push' }).rules.map(r => r.id)).toContain('USR-API-001');
	});
});

describe('debounce', () => {
	test('runs once, 500 ms after the last call', () => {
		vi.useFakeTimers();
		const fn = vi.fn();
		const d = debounce(fn, LAYER_RELOAD_DEBOUNCE_MS);
		d.call();
		vi.advanceTimersByTime(400);
		d.call();
		vi.advanceTimersByTime(400);
		expect(fn).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
		d.call();
		d.dispose();
		vi.advanceTimersByTime(1000);
		expect(fn).toHaveBeenCalledTimes(1);
		expect(LAYER_RELOAD_DEBOUNCE_MS).toBe(500);
	});
});
