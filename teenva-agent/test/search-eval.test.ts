import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { chunkSource, rankChunks, trustedIndex } from '../src/search-index.ts';
import type { SearchChunk } from '../src/search-index.ts';

interface Question {
	query: string;
	path: string;
	symbol: string;
}

const root = path.join(import.meta.dirname, 'fixtures/where-is');

function sourceFiles(directory: string): Array<{ path: string; content: string }> {
	const found: Array<{ path: string; content: string }> = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			found.push(...sourceFiles(full));
			continue;
		}
		if (entry.name.endsWith('.ts')) {
			found.push({ path: path.relative(root, full), content: readFileSync(full, 'utf8') });
		}
	}
	return found;
}

function readQuestions(): Question[] {
	const parsed: unknown = JSON.parse(readFileSync(path.join(root, 'questions.json'), 'utf8'));
	if (!Array.isArray(parsed)) {
		return [];
	}
	const questions: Question[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			continue;
		}
		const record = Object.fromEntries(Object.entries(item));
		if (typeof record.query === 'string' && typeof record.path === 'string' && typeof record.symbol === 'string') {
			questions.push({ query: record.query, path: record.path, symbol: record.symbol });
		}
	}
	return questions;
}

function literalHit(files: Array<{ path: string; content: string }>, query: string, expectedPath: string): boolean {
	const file = files.find(item => item.path === expectedPath);
	if (!file) {
		return false;
	}
	return file.content.split('\n').some(line => line.includes(query));
}

function ripgrepFiles(query: string): string[] {
	try {
		const output = execFileSync('rg', ['-F', '-l', '-g', '*.ts', query, path.join(root, 'src')], { encoding: 'utf8' });
		return output.split('\n').filter(line => line.length > 0).map(line => path.relative(root, line));
	} catch (error) {
		const record = Object.fromEntries(Object.entries(error as Record<string, unknown>));
		if (record.status === 1) {
			return [];
		}
		throw error;
	}
}

describe('where-is search set', () => {
	it('ranks the hashed index above a literal ripgrep of the question', () => {
		const files = sourceFiles(path.join(root, 'src'));
		const chunks: SearchChunk[] = files.flatMap(file => chunkSource(file.path, file.content));
		const index = trustedIndex(chunks);
		assert.equal(index.trustworthy, true);
		const questions = readQuestions();
		assert.equal(questions.length, 8);
		let semanticCorrect = 0;
		let literalCorrect = 0;
		const rows: string[] = [];
		for (const question of questions) {
			const top = rankChunks(question.query, index.chunks)[0];
			const semantic = Boolean(top && top.path === question.path && top.symbol === question.symbol);
			const literal = literalHit(files, question.query, question.path);
			const rg = ripgrepFiles(question.query);
			const literalFiles = files.filter(file => file.content.split('\n').some(line => line.includes(question.query))).map(file => file.path);
			assert.deepEqual(rg.sort(), literalFiles.sort());
			if (semantic) {
				semanticCorrect += 1;
			}
			if (literal) {
				literalCorrect += 1;
			}
			const found = top ? `${top.path}:${top.symbol}` : 'none';
			const rgText = rg.length > 0 ? rg.join(',') : 'none';
			rows.push(`${question.query} | ${question.path}:${question.symbol} | ${literal ? 'hit' : 'miss'} | ${rgText} | ${semantic ? 'hit' : 'miss'} | ${found}`);
		}
		assert.deepEqual(rows, [
			'where do we open the database? | src/db.ts:openDatabase | miss | src/notes.ts | hit | src/db.ts:openDatabase',
			'where is the session restored? | src/session.ts:restoreSession | miss | none | hit | src/session.ts:restoreSession',
			'where do we redact a secret? | src/secrets.ts:redactSecrets | miss | none | hit | src/secrets.ts:redactSecrets',
			'how is the hook result interpreted? | src/hooks.ts:interpretHookStdout | miss | none | hit | src/hooks.ts:interpretHookStdout',
			'where do we persist the checkpoint? | src/checkpoint.ts:persistCheckpoint | miss | none | hit | src/checkpoint.ts:persistCheckpoint',
			'where do we count a unique match? | src/edit.ts:uniqueMatchCount | miss | none | hit | src/edit.ts:uniqueMatchCount',
			'where do we persist rows? | src/rows.ts:saveRows | miss | none | hit | src/rows.ts:saveRows',
			'where is the icon rendered? | src/ui.ts:renderIcon | miss | none | hit | src/ui.ts:renderIcon',
		]);
		assert.equal(semanticCorrect, 8);
		assert.equal(literalCorrect, 0);
		assert.ok(semanticCorrect > literalCorrect);
	});
});
