import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TeenvaHost } from '../types.ts';
import type { HarnessTask, JudgeResult, JudgeSpec } from './types.ts';

/**
 * The `buildPasses` judge (8.7.F1): does the code the agent left behind compile? It runs the task's own build command,
 * or the one it detects in the workspace, and records the exit code, the first error lines and the duration.
 *
 * Three outcomes. `passed` and `failed` count toward the compile rate. `skipped` (no build command found, the toolchain
 * is not installed, no runner, or `TEENVA_HARNESS_BUILD=0`) is neither: it never fails a task and is left out of the rate.
 */

export type BuildStatusKind = 'passed' | 'failed' | 'skipped';

export interface BuildCheckResult {
	status: BuildStatusKind;
	/** The command that ran (or would have run). Undefined when none was found. */
	command?: string;
	/** Where the command came from: `task`, `package.json`, `tsconfig`, `go.mod`, `Cargo.toml`, `python`, `pom.xml`. */
	source?: string;
	exitCode?: number;
	durationMs: number;
	/** The first few error lines of the output, each clipped. */
	errorLines: string[];
	detail: string;
}

export interface BuildRunInput {
	command: string;
	cwd: string;
	/** Workspace files by path relative to the root. A runner that works on a copy writes these out. */
	files: Record<string, string>;
	timeoutMs: number;
}

export type BuildRunner = (input: BuildRunInput) => Promise<{ exitCode: number; output: string }>;

export interface DetectedBuild {
	command: string;
	source: string;
}

export const BUILD_TIMEOUT_MS = 120_000;
const MAX_ERROR_LINES = 5;
const MAX_LINE = 200;
const OUTPUT_CLIP = 200_000;

/** Off when `TEENVA_HARNESS_BUILD` is `0`, `off`, `false` or `no`: every `buildPasses` judge then skips. */
export function harnessBuildEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_HARNESS_BUILD ?? '').trim());
}

/**
 * Pick the build or compile command for a workspace. A command given by the task always wins. Files are keyed by path
 * relative to the workspace root. Returns undefined when nothing is recognised (the judge then skips).
 */
export function detectBuildCommand(files: Readonly<Record<string, string>>, taskCommand?: string): DetectedBuild | undefined {
	const given = taskCommand?.trim();
	if (given) {
		return { command: given, source: 'task' };
	}
	const names = Object.keys(files).map(file => file.replace(/\\/g, '/').replace(/^\.\//, ''));
	const has = (name: string) => names.includes(name);
	const tsconfig = has('tsconfig.json');
	const manifest = files['package.json'];
	if (manifest !== undefined) {
		const scripts = packageScripts(manifest);
		if (typeof scripts.build === 'string' && scripts.build.trim()) {
			return { command: 'npm run build', source: 'package.json' };
		}
		for (const name of ['typecheck', 'type-check', 'check-types', 'tsc']) {
			if (typeof scripts[name] === 'string' && scripts[name]!.trim()) {
				return { command: `npm run ${name}`, source: 'package.json' };
			}
		}
	}
	if (tsconfig) {
		return { command: 'npx --no-install tsc --noEmit -p tsconfig.json', source: 'tsconfig' };
	}
	if (has('go.mod')) {
		return { command: 'go build ./...', source: 'go.mod' };
	}
	if (has('Cargo.toml')) {
		return { command: 'cargo check', source: 'Cargo.toml' };
	}
	if (has('pom.xml')) {
		return { command: 'mvn -q -o compile', source: 'pom.xml' };
	}
	if (has('pyproject.toml') || has('setup.py') || names.some(name => name.endsWith('.py'))) {
		return { command: 'python3 -m compileall -q -x "(^|/)(node_modules|\\.venv|venv|\\.git)(/|$)" .', source: 'python' };
	}
	return undefined;
}

function packageScripts(manifest: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(manifest) as { scripts?: unknown };
		return parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts) ? parsed.scripts as Record<string, unknown> : {};
	} catch {
		return {};
	}
}

const TOOLCHAIN_MISSING = /command not found|could not determine executable|is not recognized as an internal|not found in PATH|No such file or directory.*\b(?:tsc|cargo|go|python3?|mvn)\b|npm error code E404|Cannot find module '.*typescript/i;
const ERROR_LINE = /\berror\b|\bFAIL(?:ED)?\b|SyntaxError|Traceback|\bTS\d{3,5}\b|cannot find|undefined:|expected|panicked/i;

/** The first few lines that look like errors, else the first non-empty lines. Clipped. */
export function firstErrorLines(output: string, max = MAX_ERROR_LINES): string[] {
	const lines = output.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
	const errors = lines.filter(line => ERROR_LINE.test(line));
	return (errors.length > 0 ? errors : lines).slice(0, max).map(line => line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);
}

export interface RunBuildCheckInput {
	/** Workspace files by path relative to the root. */
	files: Record<string, string>;
	cwd: string;
	/** `JudgeSpec.command` of a `buildPasses` judge. Wins over detection. */
	command?: string;
	timeoutMs?: number;
	runner?: BuildRunner;
	env?: Record<string, string | undefined>;
	now?: () => number;
}

/** Detect (or take) the build command, run it, and classify the outcome. Never throws. */
export async function runBuildCheck(input: RunBuildCheckInput): Promise<BuildCheckResult> {
	const now = input.now ?? Date.now;
	const started = now();
	const skipped = (detail: string, found?: DetectedBuild): BuildCheckResult => ({
		status: 'skipped', command: found?.command, source: found?.source, durationMs: 0, errorLines: [], detail,
	});
	if (!harnessBuildEnabled(input.env)) {
		return skipped('skipped: TEENVA_HARNESS_BUILD=0');
	}
	const found = detectBuildCommand(input.files, input.command);
	if (!found) {
		return skipped('skipped: no build or compile command found in the workspace');
	}
	if (!input.runner) {
		return skipped(`skipped: no build runner for ${found.command}`, found);
	}
	const timeoutMs = input.timeoutMs ?? BUILD_TIMEOUT_MS;
	let outcome: { exitCode: number; output: string };
	try {
		outcome = await withTimeout(input.runner({ command: found.command, cwd: input.cwd, files: input.files, timeoutMs }), timeoutMs + Math.min(5_000, timeoutMs));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			status: 'failed', command: found.command, source: found.source, durationMs: now() - started,
			errorLines: [message.slice(0, MAX_LINE)], detail: `${found.command} did not finish: ${message.slice(0, MAX_LINE)}`,
		};
	}
	const durationMs = now() - started;
	const output = outcome.output.slice(0, OUTPUT_CLIP);
	if (outcome.exitCode !== 0 && found.source !== 'task' && (outcome.exitCode === 127 || TOOLCHAIN_MISSING.test(output))) {
		return {
			status: 'skipped', command: found.command, source: found.source, exitCode: outcome.exitCode, durationMs,
			errorLines: firstErrorLines(output, 2), detail: `skipped: toolchain for ${found.command} is not installed`,
		};
	}
	const passed = outcome.exitCode === 0;
	const errorLines = passed ? [] : firstErrorLines(output);
	return {
		status: passed ? 'passed' : 'failed',
		command: found.command,
		source: found.source,
		exitCode: outcome.exitCode,
		durationMs,
		errorLines,
		detail: passed ? `${found.command} exit 0 in ${durationMs}ms` : `${found.command} exit ${outcome.exitCode}: ${errorLines[0] ?? 'no output'}`,
	};
}

/**
 * The judge result for a build check. A skipped check reports `passed: true` with `skipped: true`, so it cannot fail a
 * task; the scorecard counts it as neither a pass nor a fail.
 */
export function buildPassesJudge(check: BuildCheckResult | undefined): JudgeResult {
	if (!check) {
		return { type: 'buildPasses', passed: true, skipped: true, detail: 'skipped: build check did not run' };
	}
	return {
		type: 'buildPasses',
		passed: check.status !== 'failed',
		skipped: check.status === 'skipped',
		detail: check.detail,
		build: {
			status: check.status,
			command: check.command,
			exitCode: check.exitCode,
			durationMs: check.durationMs,
			errorLines: check.errorLines,
		},
	};
}

/** Compile outcome of one judge result: 1 passed, 0 failed, undefined when it was skipped or is not a build judge. */
export function judgeCompileValue(judge: Pick<JudgeResult, 'type' | 'passed' | 'skipped'>): 0 | 1 | undefined {
	if (judge.type !== 'buildPasses' || judge.skipped) {
		return undefined;
	}
	return judge.passed ? 1 : 0;
}

/** Final workspace files of a host, by path relative to its root. Files outside the root are left out. */
export function workspaceFilesOf(host: { workspaceRoot: string; files: ReadonlyMap<string, string> }): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [file, content] of host.files) {
		const rel = path.relative(host.workspaceRoot, file).replace(/\\/g, '/');
		if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
			out[rel] = content;
		}
	}
	return out;
}

/** Build check for a harness task, or undefined when the task has no `buildPasses` judge. */
export async function runTaskBuildCheck(input: {
	task: HarnessTask;
	host: { workspaceRoot: string; files: ReadonlyMap<string, string> };
	driver: 'script' | 'live';
	runner?: BuildRunner;
	env?: Record<string, string | undefined>;
}): Promise<BuildCheckResult | undefined> {
	const spec = input.task.judges.find(judge => judge.type === 'buildPasses');
	if (!spec) {
		return undefined;
	}
	// A scripted task has no toolchain behind its in-memory files, so it supplies the result of the build as a fake.
	const fake = input.task.buildResult;
	const runner = input.runner ?? (fake ? fakeBuildRunner(fake) : input.driver === 'live' ? tempDirBuildRunner : undefined);
	return runBuildCheck({
		files: workspaceFilesOf(input.host),
		cwd: input.host.workspaceRoot,
		command: typeof spec.command === 'string' ? spec.command : undefined,
		timeoutMs: specTimeout(spec),
		runner,
		env: input.env,
	});
}

function specTimeout(spec: JudgeSpec): number | undefined {
	return typeof spec.timeoutMs === 'number' && spec.timeoutMs > 0 ? spec.timeoutMs : undefined;
}

/** A runner that answers with a fixed result. For scripted tasks and tests. */
export function fakeBuildRunner(result: { exitCode: number; output: string }): BuildRunner {
	return async () => ({ exitCode: result.exitCode, output: result.output });
}

/** Run the build through a host (a real workspace on disk). The host decides what a timeout does. */
export function hostBuildRunner(host: Pick<TeenvaHost, 'runCommand'>): BuildRunner {
	return async input => {
		const result = await host.runCommand(input.command, input.cwd, { timeoutMs: input.timeoutMs });
		return { exitCode: result.exitCode, output: result.output };
	};
}

/**
 * Write the files to a fresh temp directory and run the command there, so a build can never touch the user's
 * workspace. The directory is removed afterwards. A timeout kills the process group.
 */
export const tempDirBuildRunner: BuildRunner = async input => {
	const dir = await mkdtemp(path.join(tmpdir(), 'teenva-build-'));
	try {
		for (const [rel, content] of Object.entries(input.files)) {
			const target = path.resolve(dir, rel);
			if (!target.startsWith(`${dir}${path.sep}`)) {
				continue;
			}
			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(target, content, 'utf8');
		}
		return await spawnClipped(input.command, dir, input.timeoutMs);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

/**
 * The code that runs was written by the model, so it does not get the API key. NODE_TEST_CONTEXT would make a
 * `node --test` started from another test run exit 0 without running anything.
 */
function commandEnv(): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT' && !/KEY|TOKEN|SECRET|PASSWORD/i.test(name)));
}

function spawnClipped(command: string, cwd: string, timeoutMs: number): Promise<{ exitCode: number; output: string }> {
	return new Promise(resolve => {
		const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: commandEnv() });
		let output = '';
		let timedOut = false;
		const push = (chunk: Buffer) => {
			if (output.length < OUTPUT_CLIP) {
				output += chunk.toString('utf8');
			}
		};
		child.stdout.on('data', push);
		child.stderr.on('data', push);
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				if (child.pid) {
					process.kill(-child.pid, 'SIGKILL');
				}
			} catch {
				child.kill('SIGKILL');
			}
		}, timeoutMs);
		child.on('error', error => {
			clearTimeout(timer);
			resolve({ exitCode: 127, output: `${output}${error.message}` });
		});
		child.on('close', code => {
			clearTimeout(timer);
			resolve(timedOut
				? { exitCode: 124, output: `${output}\nerror: build timed out after ${timeoutMs}ms` }
				: { exitCode: code ?? 1, output });
		});
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
	});
	return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
