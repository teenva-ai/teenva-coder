/**
 * One redacted line per agent step, a Markdown draft grouped by phase, and cleanup of logs older than 30 days.
 */

import { mkdir, readdir, readFile, stat, unlink, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { redactSecrets } from './secrets.ts';
import { workspaceSessionsDir } from './workspace-state.ts';

export const ACTIVITY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface ActivityLine {
	at: string;
	agent: string;
	tool: string;
	target: string;
	size: number;
	outcome: string;
	note: string;
}

const READ = new Set(['read_file', 'read_files', 'list_dir']);
const SEARCH = new Set(['grep_search', 'file_search', 'semantic_search', 'explore_code', 'find_references', 'repo_intel']);
const EDIT = new Set(['create_file', 'replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file', 'apply_patch', 'edit', 'delete_file', 'edit_files']);
const CHECK = new Set(['get_errors', 'runTests', 'run_tests', 'run_task']);
const COMMAND = new Set(['run_in_terminal', 'run_terminal', 'get_terminal_output']);

export function activitySessionId(sessionId: string): string {
	return sessionId.replace(/[^\w.-]/g, '_').slice(0, 80);
}

export function activityLogPath(root: string, sessionId: string): string {
	return path.join(workspaceSessionsDir(root), `${activitySessionId(sessionId)}.activity.jsonl`);
}

export function phaseOf(tool: string): 'read' | 'search' | 'edit' | 'check' | 'command' | 'subagent' | 'other' {
	const name = tool.split(/[./]/).pop() ?? tool;
	if (READ.has(name)) {
		return 'read';
	}
	if (SEARCH.has(name)) {
		return 'search';
	}
	if (EDIT.has(name)) {
		return 'edit';
	}
	if (CHECK.has(name)) {
		return 'check';
	}
	if (COMMAND.has(name)) {
		return 'command';
	}
	if (/subagent/i.test(name) || name === 'runSubagent' || name === 'run_subagent') {
		return 'subagent';
	}
	return 'other';
}

export function activityTarget(args: unknown): string {
	let record: Record<string, unknown> = {};
	if (typeof args === 'string') {
		try {
			const parsed = JSON.parse(args) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				record = parsed as Record<string, unknown>;
			}
		} catch {
			return '';
		}
	} else if (args && typeof args === 'object' && !Array.isArray(args)) {
		record = args as Record<string, unknown>;
	}
	const value = [record.filePath, record.path, record.query, record.pattern, record.command, record.target, record.glob].find(item => typeof item === 'string' && item.trim());
	return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
}

export function redactActivity(line: ActivityLine): ActivityLine {
	return {
		at: line.at,
		agent: redactSecrets(line.agent).slice(0, 80),
		tool: line.tool.slice(0, 80),
		target: redactSecrets(line.target).slice(0, 160),
		size: Math.max(0, Math.round(line.size)),
		outcome: redactSecrets(line.outcome).slice(0, 80),
		note: redactSecrets(line.note).replace(/\s+/g, ' ').trim().slice(0, 160),
	};
}

export async function appendActivity(root: string, sessionId: string, line: ActivityLine, now = Date.now()): Promise<void> {
	const file = activityLogPath(root, sessionId);
	await mkdir(path.dirname(file), { recursive: true });
	await appendFile(file, `${JSON.stringify(redactActivity({ ...line, at: line.at || new Date(now).toISOString() }))}\n`, 'utf8');
}

export async function cleanupActivityLogs(root: string, now = Date.now()): Promise<string[]> {
	const dir = workspaceSessionsDir(root);
	let names: string[] = [];
	try {
		names = await readdir(dir);
	} catch {
		return [];
	}
	const removed: string[] = [];
	for (const name of names) {
		if (!name.endsWith('.activity.jsonl')) {
			continue;
		}
		const file = path.join(dir, name);
		try {
			const info = await stat(file);
			if (now - info.mtimeMs > ACTIVITY_MAX_AGE_MS) {
				await unlink(file);
				removed.push(file);
			}
		} catch {
			// A missing file is already gone.
		}
	}
	return removed;
}

export async function readActivityLog(root: string, sessionId: string): Promise<ActivityLine[]> {
	try {
		const text = await readFile(activityLogPath(root, sessionId), 'utf8');
		return text.split('\n').flatMap(line => {
			if (!line.trim()) {
				return [];
			}
			try {
				const parsed = JSON.parse(line) as Partial<ActivityLine>;
				return parsed.tool ? [redactActivity({
					at: String(parsed.at ?? ''),
					agent: String(parsed.agent ?? ''),
					tool: String(parsed.tool),
					target: String(parsed.target ?? ''),
					size: Number(parsed.size) || 0,
					outcome: String(parsed.outcome ?? ''),
					note: String(parsed.note ?? ''),
				})] : [];
			} catch {
				return [];
			}
		});
	} catch {
		return [];
	}
}

const PHASE_TITLE: Record<ReturnType<typeof phaseOf>, string> = {
	read: 'Files read',
	search: 'Searches',
	edit: 'Edits',
	check: 'Checks',
	command: 'Commands',
	subagent: 'Subagents',
	other: 'Other steps',
};

/** Markdown draft of the log, grouped by phase. */
export function activityDraft(lines: readonly ActivityLine[]): string {
	if (lines.length === 0) {
		return '';
	}
	const started = Date.parse(lines[0].at);
	const ended = Date.parse(lines.at(-1)?.at ?? '');
	const seconds = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, Math.round((ended - started) / 1000)) : 0;
	const groups = new Map<ReturnType<typeof phaseOf>, ActivityLine[]>();
	for (const line of lines) {
		const phase = phaseOf(line.tool);
		const list = groups.get(phase) ?? [];
		list.push(line);
		groups.set(phase, list);
	}
	const out = ['# Steps', '', `Time spent: ${seconds}s`, ''];
	for (const phase of ['read', 'search', 'edit', 'check', 'command', 'subagent', 'other'] as const) {
		const group = groups.get(phase);
		if (!group?.length) {
			continue;
		}
		out.push(`## ${PHASE_TITLE[phase]}`);
		const seen = new Set<string>();
		for (const line of group) {
			const label = [line.tool, line.target, line.outcome, line.note].filter(Boolean).join(' — ');
			if (seen.has(label)) {
				continue;
			}
			seen.add(label);
			out.push(`- ${label}`);
		}
		out.push('');
	}
	const examined = new Set(lines.filter(line => phaseOf(line.tool) === 'read' || phaseOf(line.tool) === 'search').map(line => line.target).filter(Boolean));
	out.push('## Not examined');
	out.push(examined.size > 0 ? 'Files outside the reads and searches listed above were not opened.' : 'No reads or searches were recorded.');
	return out.join('\n').trim();
}
