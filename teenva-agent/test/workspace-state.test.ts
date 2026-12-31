import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CodeIndexStore, codeIndexDbPath } from '../src/code-index/store.ts';
import { configureEmbedder } from '../src/code-index/embeddings.ts';
import { activityLogPath } from '../src/activity-log.ts';
import { sessionLogPath } from '../src/compaction.ts';
import { architectureCachePath, planFilePath, teenvaHome, workspaceIndexDir, workspaceSessionsDir, workspaceStateDir } from '../src/workspace-state.ts';

configureEmbedder({ enabled: false });

describe('workspace state', () => {
	it('stores the index and sessions outside the project', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-state-'));
		try {
			const store = CodeIndexStore.openWorkspace(root);
			store.close();
			assert.equal(codeIndexDbPath(root).startsWith(workspaceIndexDir(root)), true);
			assert.equal(codeIndexDbPath(root).startsWith(root), false);
			assert.equal(sessionLogPath(root, 'chat-1').startsWith(workspaceSessionsDir(root)), true);
			assert.equal(activityLogPath(root, 'chat-1').startsWith(root), false);
			assert.equal(existsSync(path.join(root, '.teenva', 'index')), false);
			assert.equal(workspaceStateDir(root).startsWith(teenvaHome()), true);
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(workspaceStateDir(root), { recursive: true, force: true });
		}
	});

	it('moves an older project index and session folder out of the repository', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-state-legacy-'));
		try {
			mkdirSync(path.join(root, '.teenva', 'index'), { recursive: true });
			mkdirSync(path.join(root, '.teenva', 'sessions'), { recursive: true });
			mkdirSync(path.join(root, '.teenva', 'rules'), { recursive: true });
			writeFileSync(path.join(root, '.teenva', 'index', 'code.sqlite'), 'index');
			writeFileSync(path.join(root, '.teenva', 'sessions', 'chat.jsonl'), 'session');
			writeFileSync(path.join(root, '.teenva', 'architecture.json'), '{"fileCount":1}');
			writeFileSync(path.join(root, '.teenva', 'plan.json'), '{"title":"Plan"}');
			writeFileSync(path.join(root, '.teenva', 'rules', 'own.md'), 'rule');
			writeFileSync(path.join(root, '.teenva', 'memories.md'), 'memory');
			assert.equal(readFileSync(path.join(workspaceIndexDir(root), 'code.sqlite'), 'utf8'), 'index');
			assert.equal(readFileSync(path.join(workspaceSessionsDir(root), 'chat.jsonl'), 'utf8'), 'session');
			assert.equal(readFileSync(architectureCachePath(root), 'utf8'), '{"fileCount":1}');
			assert.equal(readFileSync(planFilePath(root), 'utf8'), '{"title":"Plan"}');
			assert.equal(existsSync(path.join(root, '.teenva', 'index')), false);
			assert.equal(existsSync(path.join(root, '.teenva', 'sessions')), false);
			assert.equal(existsSync(path.join(root, '.teenva', 'architecture.json')), false);
			assert.equal(existsSync(path.join(root, '.teenva', 'plan.json')), false);
			assert.equal(readFileSync(path.join(root, '.teenva', 'rules', 'own.md'), 'utf8'), 'rule');
			assert.equal(readFileSync(path.join(root, '.teenva', 'memories.md'), 'utf8'), 'memory');
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(workspaceStateDir(root), { recursive: true, force: true });
		}
	});
});
