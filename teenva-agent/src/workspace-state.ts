/**
 * Generated index and session files live outside the project, under the user's Teenva home,
 * the same way the editor keeps workspace details outside the repository.
 *
 * Project files stay in the workspace: `.teenva/rules`, `.teenva/skills`, `.teenva/memories.md`,
 * `.teenva/knowledge`, and `.teenvaignore`. Everything else Coder generates stays in this user folder.
 *
 * Override the home with `TEENVA_HOME`. Tests use a temporary home so they do not write into
 * the real user folder.
 */

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const migrated = new Set<string>();

/** User folder for models, checkpoints, and per-workspace generated files. */
export function teenvaHome(home = os.homedir()): string {
	const override = process.env.TEENVA_HOME?.trim();
	if (override) {
		return path.resolve(override);
	}
	if (process.env.NODE_TEST_CONTEXT || process.env.VITEST || process.env.VITEST_WORKER_ID) {
		return path.join(os.tmpdir(), 'teenvacoder-test-home');
	}
	return path.join(home, '.teenvacoder');
}

/** Stable id for one workspace path. */
export function workspaceStateId(workspaceRoot: string): string {
	const resolved = path.resolve(workspaceRoot);
	const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * Folder that holds this workspace's generated index and session files.
 * An older project that still has `.teenva/index` or `.teenva/sessions` is moved here once.
 */
export function workspaceStateDir(workspaceRoot: string): string {
	const dir = path.join(teenvaHome(), 'workspaces', workspaceStateId(workspaceRoot));
	migrateLegacyState(workspaceRoot, dir);
	return dir;
}

export function workspaceIndexDir(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'index');
}

export function workspaceSessionsDir(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'sessions');
}

export function sessionMetricsPath(workspaceRoot: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(workspaceRoot), `${sessionId}.metrics.jsonl`);
}

export function architectureCachePath(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'architecture.json');
}

export function planFilePath(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'plan.json');
}

export function workspaceAudioDir(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'audio');
}

export function designSpecPath(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'design-spec.png');
}

export function scheduleFilePath(workspaceRoot: string): string {
	return path.join(workspaceStateDir(workspaceRoot), 'schedule.json');
}

/** True when `target` is this workspace's generated state, which the project itself does not contain. */
export function isWorkspaceStatePath(workspaceRoot: string, target: string): boolean {
	const state = path.resolve(workspaceStateDir(workspaceRoot));
	const resolved = path.resolve(target);
	const relative = path.relative(state, resolved);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function migrateLegacyState(workspaceRoot: string, stateDir: string): void {
	const key = `${teenvaHome()}\0${path.resolve(workspaceRoot)}\0${stateDir}`;
	if (migrated.has(key)) {
		return;
	}
	migrated.add(key);
	const root = path.resolve(workspaceRoot);
	moveLegacy(path.join(root, '.teenva', 'index'), path.join(stateDir, 'index'));
	moveLegacy(path.join(root, '.teenva', 'sessions'), path.join(stateDir, 'sessions'));
	moveLegacy(path.join(root, '.teenva', 'audio'), path.join(stateDir, 'audio'));
	for (const name of ['architecture.json', 'plan.json', 'design-spec.png', 'schedule.json', 'search-index.json']) {
		moveLegacy(path.join(root, '.teenva', name), path.join(stateDir, name));
	}
	for (const name of ['harness', 'harness-live', 'harness-knowledge', 'harness-lesson-eval', 'decision-gate']) {
		moveLegacy(path.join(root, '.teenva', name), path.join(stateDir, name));
	}
	removeGeneratedLeftovers(path.join(root, '.teenva'), stateDir);
	try {
		mkdirSync(stateDir, { recursive: true });
		const marker = path.join(stateDir, 'workspace.json');
		if (!existsSync(marker)) {
			writeFileSync(marker, `${JSON.stringify({ root })}\n`, 'utf8');
		}
	} catch {
		// The next write creates the folder. A missing marker does not block the index.
	}
}

function moveLegacy(from: string, to: string): void {
	if (!existsSync(from) || existsSync(to)) {
		return;
	}
	try {
		mkdirSync(path.dirname(to), { recursive: true });
		renameSync(from, to);
	} catch {
		try {
			cpSync(from, to, { recursive: true });
			rmSync(from, { recursive: true, force: true });
		} catch {
			// Leave the old folder. The new location is rebuilt if the copy did not finish.
		}
	}
	removeEmptyLegacyParent(path.dirname(from));
}

const GENERATED_LEFTOVERS = new Set([
	'index', 'sessions', 'audio', 'architecture.json', 'plan.json', 'design-spec.png', 'schedule.json', 'search-index.json',
	'harness', 'harness-live', 'harness-knowledge', 'harness-lesson-eval', 'decision-gate',
]);

/** If the new folder already has the file, drop the copy that is still inside the project. */
function removeGeneratedLeftovers(teenvaDir: string, stateDir: string): void {
	let names: string[] = [];
	try {
		names = readdirSync(teenvaDir);
	} catch {
		return;
	}
	for (const name of names) {
		if (!GENERATED_LEFTOVERS.has(name) || !existsSync(path.join(stateDir, name))) {
			continue;
		}
		try {
			rmSync(path.join(teenvaDir, name), { recursive: true, force: true });
		} catch {
			// A locked file stays until the next open.
		}
	}
	removeEmptyLegacyParent(teenvaDir);
}

function removeEmptyLegacyParent(dir: string): void {
	try {
		if (!statSync(dir).isDirectory()) {
			return;
		}
		if (readdirSync(dir).length === 0) {
			rmSync(dir, { recursive: true, force: true });
		}
	} catch {
		// A project `.teenva` folder that still holds rules or memories stays.
	}
}
