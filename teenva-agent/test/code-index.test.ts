import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	NEURAL_EMBED_DIMS,
	configureEmbedder,
	createEmbedder,
	ensureTreeSitter,
	extractFileAsync,
	loadIgnoreFromFiles,
	parseIgnoreText,
	parseTsconfigPaths,
	reciprocalRankFusion,
	resolveWithAliases,
	shouldExcludePath,
	summarizeLatencies,
	type CodeIndexHit,
} from '../src/code-index/index.ts';

// Keep unit tests offline unless a case injects a fake embedder.
configureEmbedder({ enabled: false });

function fakeNeuralVectors(texts: string[]): number[][] {
	return texts.map(text => {
		const vector = new Array<number>(NEURAL_EMBED_DIMS).fill(0);
		const terms = text.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
		for (const term of terms) {
			let hash = 2166136261;
			for (let index = 0; index < term.length; index++) {
				hash ^= term.charCodeAt(index);
				hash = Math.imul(hash, 16777619);
			}
			const bucket = Math.abs(hash) % NEURAL_EMBED_DIMS;
			vector[bucket] += 1;
		}
		const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
		return vector.map(value => value / norm);
	});
}

describe('code index', () => {
	it('upserts, skips unchanged hashes, and finds path/symbol/hash hits', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			const source = [
				'export function openDatabase() {',
				'  return connect();',
				'}',
				'export function closeDatabase() {',
				'  return 0;',
				'}',
			].join('\n');
			const first = store.upsertFile('src/db.ts', source);
			assert.equal(first.changed, true);
			assert.ok(first.symbols.some(symbol => symbol.name === 'openDatabase'));

			const second = store.upsertFile('src/db.ts', source);
			assert.equal(second.changed, false);

			const pathHits = store.query('src/db.ts');
			assert.ok(pathHits.hits.some(hit => hit.lane === 'path' && hit.path === 'src/db.ts'));

			const symbolHits = store.query('openDatabase');
			assert.ok(symbolHits.hits.some(hit => hit.lane === 'symbol' && hit.symbol === 'openDatabase'));

			const question = store.query('where do we open the database?');
			assert.ok(question.hits.length > 0);
			assert.match(question.note, /Search:/);

			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('extracts AST symbols with Tree-sitter and indexes method spans', async () => {
		assert.equal(await ensureTreeSitter(), true);
		const source = [
			'export function openDatabase() {',
			'  return connect();',
			'}',
			'export class Store {',
			'  open() { return 1; }',
			'}',
			'export const helper = () => 2;',
			'const noise = 1;',
		].join('\n');
		const extracted = await extractFileAsync('src/store.ts', source);
		assert.equal(extracted.parser, 'tree-sitter');
		assert.ok(extracted.symbols.some(symbol => symbol.name === 'openDatabase' && symbol.kind === 'function_declaration'));
		assert.ok(extracted.symbols.some(symbol => symbol.name === 'Store' && symbol.kind === 'class_declaration'));
		assert.ok(extracted.symbols.some(symbol => symbol.name === 'open' && symbol.kind === 'method_definition'));
		assert.ok(extracted.symbols.some(symbol => symbol.name === 'Store' && symbol.endLine > symbol.startLine));
		assert.ok(extracted.symbols.some(symbol => symbol.name === 'helper'));
		assert.ok(!extracted.symbols.some(symbol => symbol.name === 'noise'));

		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-ast-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			const result = await store.upsertFileAsync('src/store.ts', source);
			assert.equal(result.changed, true);
			const hits = store.query('openDatabase');
			assert.ok(hits.hits.some(hit => hit.lane === 'symbol' && hit.symbol === 'openDatabase'));
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('indexes imports, refs, schema tables, endpoints, and env keys', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-intel-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			const api = [
				"import { openDatabase } from './db';",
				"import express from 'express';",
				'const app = express();',
				"app.get('/users', (_req, res) => res.json([]));",
				'export function listUsers() { return openDatabase(); }',
			].join('\n');
			const db = [
				'export function openDatabase() { return 1; }',
				'CREATE TABLE users (id INTEGER PRIMARY KEY);',
			].join('\n');
			const env = 'DATABASE_URL=\nAPI_TOKEN=\n# comment\n';
			await store.upsertFileAsync('src/db.ts', db);
			await store.upsertFileAsync('src/api.ts', api);
			await store.upsertFileAsync('.env.example', env);

			const graph = store.query('src/db.ts');
			assert.ok(graph.hits.some(hit => hit.lane === 'graph'));

			const endpoint = store.query('GET /users');
			assert.ok(endpoint.hits.some(hit => hit.symbol.includes('/users') || hit.text.includes('/users') || hit.lane === 'symbol'));

			const table = store.query('users');
			assert.ok(table.hits.some(hit => hit.symbol === 'users' || hit.text.includes('table')));

			const envHits = store.query('DATABASE_URL');
			assert.ok(envHits.hits.some(hit => hit.symbol === 'DATABASE_URL'));

			const refHits = store.query('openDatabase');
			assert.ok(refHits.hits.some(hit => hit.lane === 'ref' || hit.lane === 'symbol'));

			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('excludes noise dirs, binaries, and gitignore patterns', () => {
		const ignore = { rules: parseIgnoreText('tmp/\n*.log\n!keep.log\n') };
		assert.equal(shouldExcludePath('node_modules/pkg/index.js'), true);
		assert.equal(shouldExcludePath('src/photo.png'), true);
		assert.equal(shouldExcludePath('tmp/cache.txt', ignore), true);
		assert.equal(shouldExcludePath('notes.log', ignore), true);
		assert.equal(shouldExcludePath('keep.log', ignore), false);
		assert.equal(shouldExcludePath('src/app.ts', ignore), false);
	});

	it('scopes nested gitignore rules to their directory', () => {
		const ignore = loadIgnoreFromFiles([
			{ path: '.gitignore', content: '*.log\n' },
			{ path: 'packages/api/.gitignore', content: 'generated/\n' },
		]);
		assert.equal(shouldExcludePath('notes.log', ignore), true);
		assert.equal(shouldExcludePath('packages/api/generated/out.ts', ignore), true);
		assert.equal(shouldExcludePath('packages/web/generated/out.ts', ignore), false);
		assert.equal(shouldExcludePath('packages/api/src/app.ts', ignore), false);
	});

	it('indexes Nest, Django, OpenAPI endpoints and Prisma relations', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-api-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			await store.upsertFileAsync('users.controller.ts', [
				"@Controller('users')",
				'export class UsersController {',
				"  @Get(':id')",
				'  findOne() { return 1; }',
				'}',
			].join('\n'));
			await store.upsertFileAsync('app/urls.py', "urlpatterns = [path('api/items/', views.items)]\n");
			await store.upsertFileAsync('openapi.yaml', "paths:\n  /pets:\n    get:\n      summary: list\n");
			await store.upsertFileAsync('schema.prisma', 'model User {\n  posts Post[] @relation("UserPosts")\n}\n');

			assert.ok(store.query('GET /users').hits.length + store.query('users').hits.length > 0);
			assert.ok(store.query('api/items').hits.some(hit => hit.symbol.includes('api/items') || hit.text.includes('api/items')));
			assert.ok(store.query('/pets').hits.some(hit => hit.symbol.includes('/pets') || hit.text.includes('/pets')));
			assert.ok(store.query('posts').hits.some(hit => hit.symbol === 'posts' || hit.text.includes('relation')));
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('backfills neural vectors for indexed files missing embeddings', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-backfill-'));
		try {
			const offline = createEmbedder({ enabled: false, dims: NEURAL_EMBED_DIMS, model: 'off' });
			const store = CodeIndexStore.openWorkspace(root, offline);
			store.upsertFile('src/a.ts', 'export function alpha() { return 1; }\n');
			assert.equal(store.vectorStore.count(), 0);

			store.setEmbedder(createEmbedder({
				enabled: true,
				dims: NEURAL_EMBED_DIMS,
				model: 'fake-neural',
				embedTexts: async texts => fakeNeuralVectors(texts),
			}));
			const filled = await store.backfillNeural(10);
			assert.ok(filled >= 1);
			assert.ok(store.vectorStore.count() >= 1);
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('stores neural vectors and retrieves meaning + parent/related hits', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-neural-'));
		try {
			const embedder = createEmbedder({
				enabled: true,
				dims: NEURAL_EMBED_DIMS,
				model: 'fake-neural',
				embedTexts: async texts => fakeNeuralVectors(texts),
			});
			const store = CodeIndexStore.openWorkspace(root, embedder);
			const db = [
				'export function openDatabase() {',
				'  return connect();',
				'}',
			].join('\n');
			const api = [
				"import { openDatabase } from './db';",
				'export function listUsers() {',
				'  return openDatabase();',
				'}',
			].join('\n');
			const dbResult = await store.upsertFileAsync('src/db.ts', db);
			const apiResult = await store.upsertFileAsync('src/api.ts', api);
			assert.ok((dbResult.neuralCount ?? 0) > 0);
			assert.ok((apiResult.neuralCount ?? 0) > 0);
			assert.ok(store.vectorStore.count() >= 2);

			const result = await store.queryAsync('where do we open the database connection?', 12);
			assert.ok(result.hits.length > 0);
			assert.match(result.note, /neural|hash|symbol|fts|graph|related|parent/i);
			assert.ok(result.hits.some(hit => hit.path.includes('db') || hit.symbol.includes('openDatabase') || hit.lane === 'neural'));

			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('resolves TS path aliases and walks multi-hop imports', async () => {
		const aliases = parseTsconfigPaths(JSON.stringify({
			compilerOptions: {
				baseUrl: '.',
				paths: { '@lib/*': ['src/lib/*'] },
			},
		}));
		const known = new Set(['src/lib/db.ts', 'src/api.ts', 'src/app.ts']);
		assert.equal(resolveWithAliases('src/api.ts', '@lib/db', known, aliases), 'src/lib/db.ts');

		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-hop-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			store.setAliases(aliases);
			await store.upsertFileAsync('src/lib/db.ts', 'export function openDatabase() { return 1; }\n');
			await store.upsertFileAsync('src/api.ts', "import { openDatabase } from '@lib/db';\nexport function list() { return openDatabase(); }\n");
			await store.upsertFileAsync('src/app.ts', "import { list } from './api';\nexport function main() { return list(); }\n");
			const result = await store.queryAsync('src/app.ts', 12);
			assert.ok(result.hits.some(hit => hit.lane === 'related'));
			assert.ok(
				result.hits.some(hit => hit.path === 'src/api.ts' || hit.path === 'src/lib/db.ts'),
				'expected multi-hop neighbor of app.ts',
			);
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('extracts AST call refs instead of only heuristic identifiers', async () => {
		assert.equal(await ensureTreeSitter(), true);
		const source = [
			'export function openDatabase() { return 1; }',
			'export function boot() {',
			'  return openDatabase();',
			'}',
		].join('\n');
		// Two-file shape: caller references a name not defined locally.
		const caller = [
			"import { openDatabase } from './db';",
			'export function boot() {',
			'  return openDatabase();',
			'}',
		].join('\n');
		const extracted = await extractFileAsync('src/boot.ts', caller);
		assert.ok(extracted.refs.some(ref => ref.name === 'openDatabase' && (ref.kind === 'call' || ref.kind === 'ref')));
	});

	it('reports query latency and summarizes samples', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-code-index-latency-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			store.upsertFile('src/a.ts', 'export function alpha() { return 1; }\n');
			const result = await store.queryAsync('alpha', 8);
			assert.equal(typeof result.latencyMs, 'number');
			assert.ok((result.latencyMs ?? -1) >= 0);
			const summary = summarizeLatencies([10, 20, 30, 40, 100]);
			assert.equal(summary.count, 5);
			assert.equal(summary.p50Ms, 30);
			assert.ok(summary.meanMs > 0);
			store.close();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('fuses lanes with reciprocal rank fusion', () => {
		const pathLane: CodeIndexHit[] = [
			{ path: 'a.ts', symbol: 'a', startLine: 1, text: 'a', lane: 'path', score: 1 },
			{ path: 'b.ts', symbol: 'b', startLine: 1, text: 'b', lane: 'path', score: 1 },
		];
		const symbolLane: CodeIndexHit[] = [
			{ path: 'b.ts', symbol: 'b', startLine: 1, text: 'b', lane: 'symbol', score: 1 },
			{ path: 'c.ts', symbol: 'c', startLine: 1, text: 'c', lane: 'symbol', score: 1 },
		];
		const fused = reciprocalRankFusion([pathLane, symbolLane], 3);
		assert.equal(fused[0].path, 'b.ts');
		assert.equal(fused.length, 3);
	});

	it('extracts Kotlin and Swift symbols via regex without WASM grammars', async () => {
		const kotlin = [
			'package com.example.app',
			'import com.example.db.Database',
			'data class User(val id: Int)',
			'suspend fun openDatabase(): Database {',
			'  return Database.connect()',
			'}',
		].join('\n');
		const kotlinFile = await extractFileAsync('src/Db.kt', kotlin);
		assert.equal(kotlinFile.language, 'kotlin');
		assert.equal(kotlinFile.parser, 'regex');
		assert.ok(kotlinFile.symbols.some(symbol => symbol.name === 'User' && symbol.kind.includes('class')));
		assert.ok(kotlinFile.symbols.some(symbol => symbol.name === 'openDatabase' && symbol.kind === 'fun'));
		assert.ok(kotlinFile.imports.some(entry => entry.imported.includes('Database')));

		const swift = [
			'import Foundation',
			'public struct Store {',
			'  public func openDatabase() -> Int { return 1 }',
			'}',
			'protocol Persistable {}',
		].join('\n');
		const swiftFile = await extractFileAsync('Sources/Store.swift', swift);
		assert.equal(swiftFile.language, 'swift');
		assert.ok(swiftFile.symbols.some(symbol => symbol.name === 'Store' && symbol.kind === 'struct'));
		assert.ok(swiftFile.symbols.some(symbol => symbol.name === 'openDatabase' && symbol.kind === 'func'));
		assert.ok(swiftFile.symbols.some(symbol => symbol.name === 'Persistable' && symbol.kind === 'protocol'));
		assert.ok(swiftFile.imports.some(entry => entry.imported === 'Foundation'));
	});

	it('extracts Svelte and Vue symbols via regex without WASM grammars', async () => {
		const svelte = [
			'<script lang="ts">',
			"import Button from './Button.svelte';",
			'export let title = \"Hi\";',
			'export function save() { return title; }',
			'</script>',
			'<Button />',
			'<p>{title}</p>',
		].join('\n');
		const svelteFile = await extractFileAsync('src/Widget.svelte', svelte);
		assert.equal(svelteFile.language, 'svelte');
		assert.equal(svelteFile.parser, 'regex');
		assert.ok(svelteFile.symbols.some(symbol => symbol.name === 'save'));
		assert.ok(svelteFile.symbols.some(symbol => symbol.name === 'title' && symbol.kind === 'prop'));
		assert.ok(svelteFile.imports.some(entry => entry.imported.includes('Button.svelte')));

		const vue = [
			'<script setup>',
			"import Hello from './Hello.vue';",
			'defineProps({ label: String });',
			'function submit() { return 1; }',
			'</script>',
			'<template><Hello /></template>',
		].join('\n');
		const vueFile = await extractFileAsync('src/Form.vue', vue);
		assert.equal(vueFile.language, 'vue');
		assert.ok(vueFile.symbols.some(symbol => symbol.name === 'submit' || symbol.name.startsWith('defineProps')));
		assert.ok(vueFile.imports.some(entry => entry.imported.includes('Hello.vue')));
	});
});
