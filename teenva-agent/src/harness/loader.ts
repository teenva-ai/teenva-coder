import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { compileJudgePattern } from './judges.ts';
import type { HarnessTask } from './types.ts';

const REGEX_JUDGES = new Set(['fileMatches', 'fileNotMatches', 'anyFileMatches', 'anyFileNotMatches']);

/** Load `<dir>/<id>/task.json` fixtures. A missing directory yields no tasks. */
export async function loadHarnessTasks(directory: string): Promise<HarnessTask[]> {
	let entries;
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	const tasks: HarnessTask[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) {
			continue;
		}
		const file = path.join(directory, entry.name, 'task.json');
		let raw: string;
		try {
			raw = await readFile(file, 'utf8');
		} catch {
			continue;
		}
		tasks.push(parseHarnessTask(JSON.parse(raw), entry.name));
	}
	return tasks.sort((a, b) => a.id.localeCompare(b.id));
}

/** Validates the schema shape. Throws a readable error for a bad fixture. */
export function parseHarnessTask(value: unknown, fallbackId = 'task'): HarnessTask {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`${fallbackId}: task must be an object`);
	}
	const record = value as Record<string, unknown>;
	const id = typeof record.id === 'string' && record.id ? record.id : fallbackId;
	if (typeof record.prompt !== 'string' || !record.prompt) {
		throw new Error(`${id}: prompt is required`);
	}
	if (!Array.isArray(record.judges) || record.judges.length === 0) {
		throw new Error(`${id}: at least one judge is required`);
	}
	for (const judge of record.judges) {
		const spec = judge as { type?: unknown; pattern?: unknown; flags?: unknown; role?: unknown };
		if (typeof spec?.type === 'string' && REGEX_JUDGES.has(spec.type)) {
			const compiled = compileJudgePattern({ pattern: typeof spec.pattern === 'string' ? spec.pattern : undefined, flags: typeof spec.flags === 'string' ? spec.flags : undefined });
			if (typeof compiled === 'string') {
				throw new Error(`${id}: ${spec.type} ${compiled}`);
			}
		}
		if (spec?.role !== undefined && spec.role !== 'functional' && spec.role !== 'rule') {
			throw new Error(`${id}: judge role must be functional or rule`);
		}
	}
	return {
		id,
		title: typeof record.title === 'string' ? record.title : id,
		prompt: record.prompt,
		mode: record.mode as HarnessTask['mode'],
		tags: Array.isArray(record.tags) ? record.tags.map(String) : undefined,
		files: record.files && typeof record.files === 'object' ? record.files as Record<string, string> : undefined,
		script: Array.isArray(record.script) ? record.script as HarnessTask['script'] : undefined,
		judges: record.judges as HarnessTask['judges'],
		relevantFiles: Array.isArray(record.relevantFiles) ? record.relevantFiles.map(String) : undefined,
		cursorScore: (record.cursorScore as HarnessTask['cursorScore']) ?? 'unscored',
		expectPass: record.expectPass === false ? false : undefined,
		commandResults: Array.isArray(record.commandResults) ? record.commandResults as HarnessTask['commandResults'] : undefined,
		...(record.realCommands === true ? { realCommands: true } : {}),
		buildResult: record.buildResult && typeof record.buildResult === 'object' ? record.buildResult as HarnessTask['buildResult'] : undefined,
		...(Array.isArray(record.tempts) ? { tempts: record.tempts.map(String) } : {}),
		...(typeof record.maxTurns === 'number' && record.maxTurns > 0 ? { maxTurns: Math.floor(record.maxTurns) } : {}),
	};
}
