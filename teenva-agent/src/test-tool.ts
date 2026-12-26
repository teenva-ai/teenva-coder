import path from 'node:path';
import { reachable, type Edge } from './code-index/graph.ts';

/**
 * First-class `run_tests`: finds the project's test runner from its manifests, maps changed source files to the
 * tests that cover them, builds an argv (never a shell string), and condenses the runner output.
 * Everything here is pure except `runTestsTool`, which calls the host through two small callbacks.
 */

export type RunnerKind = 'vitest' | 'jest' | 'mocha' | 'node-test' | 'npm-script' | 'pytest' | 'unittest' | 'go' | 'cargo';
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface RunnerPlan {
	kind: RunnerKind;
	/** Directory the command runs in, relative to the workspace root ('' for the root). */
	cwd: string;
	packageManager?: PackageManager;
	/** Extra flags taken from the manifest's own test script, never from the model. */
	manifestFlags: string[];
	/** True when no manifest names the runner, so nothing shows that the project has tests. */
	guessed?: boolean;
}

export interface TestRunInput {
	files?: string[];
	pattern?: string;
	changed?: boolean;
}

export interface Argv {
	file: string;
	args: string[];
}

export const MAX_TEST_FILES = 25;
export const MAX_PATTERN = 120;
export const DEFAULT_TIMEOUT_MS = 180_000;
const OUTPUT_CLIP = 6_000;

const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec|specs)\/|[._-](?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$/i;
const JS_SOURCE = /\.[cm]?[jt]sx?$/i;
const PY_SOURCE = /\.py$/i;
const GENERIC_NAMES = new Set(['index', 'main', 'mod', 'init', '__init__', 'lib', 'types', 'utils', 'util', 'helpers', 'constants']);

export function isTestPath(file: string): boolean {
	return TEST_FILE.test(file);
}

/** A pattern is a test name filter. It is passed as the value of a flag, never as a flag. */
export function validatePattern(pattern: unknown): string | { error: string } | undefined {
	if (pattern === undefined || pattern === null || pattern === '') {
		return undefined;
	}
	if (typeof pattern !== 'string') {
		return { error: 'pattern must be a string' };
	}
	const text = pattern.trim();
	if (text.length === 0) {
		return undefined;
	}
	if (text.length > MAX_PATTERN) {
		return { error: `pattern is longer than ${MAX_PATTERN} characters` };
	}
	if (text.startsWith('-')) {
		return { error: 'pattern must not start with "-"; it is a test name filter, not a flag' };
	}
	if (/[\u0000-\u001f\u007f]/.test(text)) {
		return { error: 'pattern must not contain control characters' };
	}
	return text;
}

/** A workspace-relative path that cannot be read as a flag. */
export function safeRelativePath(file: string): string | undefined {
	const normalized = path.posix.normalize(file.replace(/\\/g, '/')).replace(/^\.\//, '');
	if (!normalized || normalized.startsWith('/') || normalized.startsWith('..') || normalized.startsWith('-') || /[\u0000-\u001f\u007f]/.test(normalized) || /^[A-Za-z]:/.test(normalized)) {
		return undefined;
	}
	return normalized;
}

// ---------------------------------------------------------------------------------------------------------------
// Runner detection

export function detectPackageManager(exists: (relative: string) => boolean): PackageManager {
	if (exists('pnpm-lock.yaml')) {
		return 'pnpm';
	}
	if (exists('yarn.lock')) {
		return 'yarn';
	}
	if (exists('bun.lockb') || exists('bun.lock')) {
		return 'bun';
	}
	return 'npm';
}

interface PackageJson {
	scripts?: Record<string, unknown>;
	dependencies?: Record<string, unknown>;
	devDependencies?: Record<string, unknown>;
}

export function parsePackageJson(text: string): PackageJson | undefined {
	try {
		const parsed = JSON.parse(text) as unknown;
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as PackageJson : undefined;
	} catch {
		return undefined;
	}
}

/** Which JavaScript runner a package.json uses, with the few flags worth keeping from its test script. */
export function detectJsRunner(pkg: PackageJson): { kind: RunnerKind; manifestFlags: string[] } | undefined {
	const script = typeof pkg.scripts?.test === 'string' ? pkg.scripts.test : '';
	const deps = { ...pkg.dependencies, ...pkg.devDependencies };
	const has = (name: string): boolean => name in deps;
	if (/\bvitest\b/.test(script) || (!script && has('vitest')) || (has('vitest') && !/\b(?:jest|mocha|node\s+(?:--[\w-=]+\s+)*--test)\b/.test(script))) {
		return { kind: 'vitest', manifestFlags: [] };
	}
	if (/\bjest\b/.test(script) || has('jest')) {
		return { kind: 'jest', manifestFlags: [] };
	}
	if (/\bmocha\b/.test(script) || has('mocha')) {
		return { kind: 'mocha', manifestFlags: [] };
	}
	if (/\bnode\s+(?:--[\w-]+(?:=\S+)?\s+)*--test\b/.test(script)) {
		return { kind: 'node-test', manifestFlags: /--experimental-strip-types/.test(script) ? ['--experimental-strip-types'] : [] };
	}
	if (script) {
		return { kind: 'npm-script', manifestFlags: [] };
	}
	return undefined;
}

export interface ProjectFs {
	exists(relative: string): Promise<boolean>;
	read(relative: string): Promise<string | undefined>;
	/** Paths of all files under a folder, relative to the root. Empty when there is no such folder. */
	filesIn?(relative: string): Promise<string[]>;
}

/** Walks up from a source file to the nearest manifest for its language, then picks a runner. */
export async function planRunner(file: string, fs: ProjectFs): Promise<RunnerPlan | undefined> {
	const language = JS_SOURCE.test(file) ? 'js' : PY_SOURCE.test(file) ? 'py' : file.endsWith('.go') ? 'go' : file.endsWith('.rs') ? 'rust' : undefined;
	if (!language) {
		return undefined;
	}
	let dir = path.posix.dirname(file);
	for (;;) {
		const dirPath = dir === '.' ? '' : dir;
		const at = (name: string): string => dirPath ? `${dirPath}/${name}` : name;
		if (language === 'js' && await fs.exists(at('package.json'))) {
			const pkg = parsePackageJson(await fs.read(at('package.json')) ?? '');
			const found = pkg ? detectJsRunner(pkg) : undefined;
			if (found) {
				const manager = await resolveManager(dirPath, fs);
				return { kind: found.kind, cwd: dirPath, packageManager: manager, manifestFlags: found.manifestFlags };
			}
		}
		if (language === 'py') {
			const markers = ['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini', 'conftest.py', 'requirements.txt', 'setup.py'];
			for (const marker of markers) {
				if (await fs.exists(at(marker))) {
					const text = await fs.read(at(marker)) ?? '';
					const pytest = marker === 'pytest.ini' || marker === 'conftest.py' || /pytest/i.test(text);
					return { kind: pytest ? 'pytest' : 'unittest', cwd: dirPath, manifestFlags: [] };
				}
			}
		}
		if (language === 'go' && await fs.exists(at('go.mod'))) {
			return { kind: 'go', cwd: dirPath, manifestFlags: [] };
		}
		if (language === 'rust' && await fs.exists(at('Cargo.toml'))) {
			// The nearest manifest wins: a member crate before its workspace root.
			return { kind: 'cargo', cwd: dirPath, manifestFlags: [] };
		}
		if (dir === '.' || dir === '/' || dir === '') {
			return language === 'py' ? planPythonWithoutManifest(file, fs) : undefined;
		}
		dir = path.posix.dirname(dir);
	}
}

/** Python needs no manifest to run tests. The test file shows the framework, and its place shows where imports start. */
async function planPythonWithoutManifest(file: string, fs: ProjectFs): Promise<RunnerPlan> {
	if (!isTestPath(file)) {
		return { kind: 'unittest', cwd: '', manifestFlags: [], guessed: true };
	}
	const text = await fs.read(file) ?? '';
	const pytest = /^\s*(?:import|from)\s+pytest\b/m.test(text) || (/^(?:async\s+)?def\s+test_/m.test(text) && !/\bunittest\b/.test(text));
	const parts = file.split('/');
	const tests = parts.findIndex(part => part === 'tests' || part === 'test');
	let root = tests > 0 ? parts.slice(0, tests) : [];
	// A folder that is itself a package is imported by its name, so the run starts above it.
	while (root.length > 0 && (await fs.exists([...root, '__init__.py'].join('/')) || new RegExp(`^\\s*(?:import|from)\\s+${root[root.length - 1]!.replace(/\W/g, '\\$&')}\\b`, 'm').test(text))) {
		root = root.slice(0, -1);
	}
	return { kind: pytest ? 'pytest' : 'unittest', cwd: root.join('/'), manifestFlags: [], guessed: true };
}

async function resolveManager(dirPath: string, fs: ProjectFs): Promise<PackageManager> {
	// The lockfile may live at the workspace root of a monorepo.
	const known = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'];
	const present = new Set<string>();
	let dir = dirPath;
	for (;;) {
		for (const name of known) {
			if (await fs.exists(dir ? `${dir}/${name}` : name)) {
				present.add(name);
			}
		}
		if (present.size > 0 || dir === '') {
			break;
		}
		dir = path.posix.dirname(dir) === '.' ? '' : path.posix.dirname(dir);
	}
	return detectPackageManager(name => present.has(name));
}

// ---------------------------------------------------------------------------------------------------------------
// Test file mapping

export interface SourceFile {
	path: string;
	content: string;
}

function stripExt(file: string): string {
	return file.replace(/\.(?:[cm]?[jt]sx?|py|rs|go)$/i, '');
}

/** Test files whose name follows the convention for `source`. Generic names (index.ts) must sit beside the source. */
export function nameMatches(source: string, testFiles: readonly string[]): string[] {
	if (isTestPath(source)) {
		return [source];
	}
	const base = path.posix.basename(stripExt(source));
	const generic = GENERIC_NAMES.has(base);
	const sourceDir = path.posix.dirname(source);
	const out: string[] = [];
	for (const test of testFiles) {
		const testBase = path.posix.basename(stripExt(test)).replace(/\.(?:test|spec)$/i, '').replace(/^test_/, '').replace(/_test$/, '');
		const dir = path.posix.dirname(test);
		if (testBase !== base) {
			continue;
		}
		const nearby = dir === sourceDir
			|| dir === path.posix.join(sourceDir, '__tests__')
			|| dir === path.posix.join(sourceDir, 'tests')
			|| dir === path.posix.join(sourceDir, 'test');
		if (generic && !nearby) {
			continue;
		}
		out.push(test);
	}
	return out;
}

const JS_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'"\n]+)['"]/g;
const PY_IMPORT = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+(?:\s*,\s*[\w.]+)*))/gm;

/** Import edges from one file, resolved against the set of known paths. */
export function importEdges(file: SourceFile, known: ReadonlySet<string>): Edge[] {
	const edges: Edge[] = [];
	const dir = path.posix.dirname(file.path);
	if (JS_SOURCE.test(file.path)) {
		JS_IMPORT.lastIndex = 0;
		for (let match = JS_IMPORT.exec(file.content); match; match = JS_IMPORT.exec(file.content)) {
			const spec = match[1]!;
			if (!spec.startsWith('.')) {
				continue;
			}
			const target = resolveJsImport(path.posix.join(dir, spec), known);
			if (target) {
				edges.push({ from: file.path, to: target });
			}
		}
	} else if (PY_SOURCE.test(file.path)) {
		PY_IMPORT.lastIndex = 0;
		for (let match = PY_IMPORT.exec(file.content); match; match = PY_IMPORT.exec(file.content)) {
			const modules = (match[1] ?? match[2] ?? '').split(',').map(item => item.trim()).filter(Boolean);
			for (const module of modules) {
				const target = resolvePyImport(module, known);
				if (target) {
					edges.push({ from: file.path, to: target });
				}
			}
		}
	}
	return edges;
}

function resolveJsImport(joined: string, known: ReadonlySet<string>): string | undefined {
	const trimmed = joined.replace(/\.[cm]?js$/, '');
	const candidates = [joined, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].map(ext => `${trimmed}${ext}`), ...['.ts', '.tsx', '.js', '.jsx'].map(ext => `${joined}/index${ext}`)];
	return candidates.find(candidate => known.has(candidate));
}

function resolvePyImport(module: string, known: ReadonlySet<string>): string | undefined {
	const relative = module.replace(/\./g, '/');
	for (const candidate of [`${relative}.py`, `${relative}/__init__.py`]) {
		if (known.has(candidate)) {
			return candidate;
		}
	}
	// A package rooted under src/ or lib/.
	for (const candidate of known) {
		if (candidate.endsWith(`/${relative}.py`) || candidate.endsWith(`/${relative}/__init__.py`)) {
			return candidate;
		}
	}
	return undefined;
}

export interface TestMapping {
	tests: string[];
	/** How each test was found, for the result text. */
	reasons: Map<string, string>;
	unmapped: string[];
}

export interface MapOptions {
	files: readonly SourceFile[];
	changed: readonly string[];
	/** Reverse lookup from the code index when the host has one. Returns workspace-relative importer paths. */
	importersOf?: (file: string) => Promise<string[] | undefined>;
	depth?: number;
}

/** Maps source files to the test files that cover them: naming convention first, then the import graph. */
export async function mapTests(options: MapOptions): Promise<TestMapping> {
	const known = new Set(options.files.map(file => file.path));
	const testFiles = [...known].filter(isTestPath);
	const reasons = new Map<string, string>();
	const unmapped: string[] = [];
	let edges: Edge[] | undefined;
	const graph = (): Edge[] => {
		edges ??= options.files.flatMap(file => importEdges(file, known));
		return edges;
	};
	for (const source of options.changed) {
		if (isTestPath(source)) {
			if (known.has(source)) {
				reasons.set(source, 'changed test');
			}
			continue;
		}
		if (source.endsWith('.go')) {
			const dir = path.posix.dirname(source);
			const sibling = testFiles.filter(test => test.endsWith('_test.go') && path.posix.dirname(test) === dir);
			for (const test of sibling) {
				reasons.set(test, `package of ${source}`);
			}
			if (sibling.length === 0) {
				unmapped.push(source);
			}
			continue;
		}
		const before = reasons.size;
		for (const test of nameMatches(source, testFiles)) {
			if (!reasons.has(test)) {
				reasons.set(test, `name of ${source}`);
			}
		}
		const viaHost = options.importersOf ? await options.importersOf(source).catch(() => undefined) : undefined;
		if (viaHost) {
			for (const importer of viaHost) {
				if (known.has(importer) && isTestPath(importer) && !reasons.has(importer)) {
					reasons.set(importer, `imports ${source} (code index)`);
				}
			}
		} else if (JS_SOURCE.test(source) || PY_SOURCE.test(source)) {
			const reached = reachable(graph(), source, options.depth ?? 3, true).reached;
			for (const item of reached) {
				if (isTestPath(item.path) && !reasons.has(item.path)) {
					reasons.set(item.path, `imports ${source}${item.distance > 1 ? ` (${item.distance} hops)` : ''}`);
				}
			}
		}
		if (reasons.size === before && !source.endsWith('.rs')) {
			unmapped.push(source);
		}
	}
	return { tests: [...reasons.keys()], reasons, unmapped };
}

// ---------------------------------------------------------------------------------------------------------------
// Command building

function execFor(manager: PackageManager | undefined, bin: string): Argv {
	switch (manager) {
		case 'pnpm':
			return { file: 'pnpm', args: ['exec', bin] };
		case 'yarn':
			return { file: 'yarn', args: [bin] };
		case 'bun':
			return { file: 'bun', args: ['x', bin] };
		default:
			return { file: 'npx', args: ['--no-install', bin] };
	}
}

export interface BuildInput {
	plan: RunnerPlan;
	/** Test files relative to plan.cwd. */
	testFiles: string[];
	pattern?: string;
	/** Go packages (relative dirs) and Rust filters. */
	packages?: string[];
	platform?: NodeJS.Platform;
}

/** The only place a command is made. Model text reaches argv only as validated paths or a flag's value. */
export function buildTestArgv(input: BuildInput): Argv {
	const { plan, testFiles, pattern } = input;
	const python = (input.platform ?? process.platform) === 'win32' ? 'python' : 'python3';
	switch (plan.kind) {
		case 'vitest': {
			const exec = execFor(plan.packageManager, 'vitest');
			return { file: exec.file, args: [...exec.args, 'run', ...testFiles, ...(pattern ? ['-t', pattern] : [])] };
		}
		case 'jest': {
			const exec = execFor(plan.packageManager, 'jest');
			return { file: exec.file, args: [...exec.args, ...(testFiles.length > 0 ? ['--runTestsByPath', ...testFiles] : []), ...(pattern ? ['-t', pattern] : [])] };
		}
		case 'mocha': {
			const exec = execFor(plan.packageManager, 'mocha');
			return { file: exec.file, args: [...exec.args, ...(pattern ? ['--grep', pattern] : []), ...testFiles] };
		}
		case 'node-test':
			return { file: 'node', args: [...plan.manifestFlags, ...(pattern ? [`--test-name-pattern=${pattern}`] : []), '--test', ...testFiles] };
		case 'npm-script': {
			const manager = plan.packageManager ?? 'npm';
			const forward = testFiles.length > 0 || pattern ? ['--', ...testFiles] : [];
			return { file: manager, args: ['run', 'test', ...forward] };
		}
		case 'pytest':
			return { file: python, args: ['-m', 'pytest', '-q', ...testFiles, ...(pattern ? ['-k', pattern] : [])] };
		case 'unittest': {
			if (testFiles.length > 0) {
				const modules = testFiles.map(file => file.replace(/\.py$/i, '').replace(/\//g, '.'));
				return { file: python, args: ['-m', 'unittest', ...modules] };
			}
			return { file: python, args: ['-m', 'unittest', 'discover', ...(pattern ? ['-k', pattern] : [])] };
		}
		case 'go': {
			const packages = (input.packages ?? []).map(dir => dir === '' ? './' : `./${dir}`);
			return { file: 'go', args: ['test', ...(pattern ? ['-run', pattern] : []), ...(packages.length > 0 ? packages : ['./...'])] };
		}
		case 'cargo':
			return { file: 'cargo', args: ['test', ...testFiles.flatMap(file => ['--test', file]), ...(pattern ? ['--', pattern] : [])] };
	}
}

/** For display only. Never executed. */
export function displayCommand(argv: Argv): string {
	return [argv.file, ...argv.args].map(part => /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`).join(' ');
}

// ---------------------------------------------------------------------------------------------------------------
// Output parsing

export interface TestSummary {
	passed?: number;
	failed?: number;
	skipped?: number;
	total?: number;
	failures: string[];
}

const FAILURE_LINE = /^\s*(?:FAIL\b|✗|×|✖|not ok\b|--- FAIL:|E\s{2,}\S|AssertionError|AssertionError\b|\w*Error:|thread '.*' panicked|panicked at|failures:\s*$)/;

export function summarizeOutput(kind: RunnerKind, output: string): TestSummary {
	const text = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
	const summary: TestSummary = { failures: [] };
	const number = (pattern: RegExp): number | undefined => {
		const match = pattern.exec(text);
		return match ? Number(match[1]) : undefined;
	};
	switch (kind) {
		case 'vitest':
		case 'jest':
		case 'npm-script': {
			const line = /^\s*Tests:?\s+(.*\d.*)$/m.exec(text)?.[1];
			if (line) {
				summary.failed = Number(/(\d+)\s+failed/.exec(line)?.[1] ?? 0);
				summary.passed = Number(/(\d+)\s+passed/.exec(line)?.[1] ?? 0);
				summary.skipped = Number(/(\d+)\s+(?:skipped|todo)/.exec(line)?.[1] ?? 0);
				summary.total = Number(/(\d+)\s+total/.exec(line)?.[1] ?? 0) || summary.failed + summary.passed + summary.skipped;
			}
			break;
		}
		case 'node-test':
			summary.passed = number(/^[ℹ#]\s*pass\s+(\d+)/m);
			summary.failed = number(/^[ℹ#]\s*fail\s+(\d+)/m);
			summary.skipped = number(/^[ℹ#]\s*skipped\s+(\d+)/m);
			summary.total = number(/^[ℹ#]\s*tests\s+(\d+)/m);
			break;
		case 'mocha':
			summary.passed = number(/(\d+)\s+passing\b/);
			summary.failed = number(/(\d+)\s+failing\b/) ?? (summary.passed !== undefined ? 0 : undefined);
			summary.skipped = number(/(\d+)\s+pending\b/);
			break;
		case 'pytest': {
			const line = /^=*\s*((?:\d+\s+\w+(?:,\s*)?)+)\s+in\s+[\d.]+s/m.exec(text)?.[1] ?? /(\d+\s+(?:passed|failed|error)[^\n]*)$/m.exec(text)?.[1];
			if (line) {
				summary.passed = Number(/(\d+)\s+passed/.exec(line)?.[1] ?? 0);
				summary.failed = Number(/(\d+)\s+(?:failed|error)/.exec(line)?.[1] ?? 0);
				summary.skipped = Number(/(\d+)\s+skipped/.exec(line)?.[1] ?? 0);
			}
			break;
		}
		case 'unittest': {
			const ran = number(/^Ran\s+(\d+)\s+tests?/m);
			summary.total = ran;
			const bad = /FAILED \(([^)]*)\)/.exec(text)?.[1];
			if (ran !== undefined) {
				summary.failed = bad ? (bad.match(/\d+/g) ?? []).reduce((sum, item) => sum + Number(item), 0) : 0;
				summary.passed = Math.max(0, ran - summary.failed);
			}
			break;
		}
		case 'go': {
			summary.failed = (text.match(/^--- FAIL:/gm) ?? []).length;
			summary.passed = (text.match(/^--- PASS:/gm) ?? []).length;
			if (summary.passed === 0 && summary.failed === 0) {
				const packages = (text.match(/^ok\s+\S+/gm) ?? []).length;
				const failedPackages = (text.match(/^FAIL\s+\S+/gm) ?? []).length;
				if (packages + failedPackages > 0) {
					summary.passed = packages;
					summary.failed = failedPackages;
				}
			}
			break;
		}
		case 'cargo': {
			let passed = 0;
			let failed = 0;
			let seen = false;
			for (const match of text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)) {
				seen = true;
				passed += Number(match[1]);
				failed += Number(match[2]);
			}
			if (seen) {
				summary.passed = passed;
				summary.failed = failed;
			}
			break;
		}
	}
	const lines = text.split('\n');
	for (let index = 0; index < lines.length && summary.failures.length < 5; index++) {
		const line = lines[index]!;
		if (!FAILURE_LINE.test(line) || /^\s*failures:\s*$/.test(line)) {
			continue;
		}
		const next = lines[index + 1]?.trim();
		const joined = next && /^(?:AssertionError|Error|Expected|expected|assert|E\s|\w+Error)/.test(next) && !FAILURE_LINE.test(lines[index + 1]!) ? `${line.trim()} :: ${next}` : line.trim();
		const clipped = joined.length > 220 ? `${joined.slice(0, 219)}…` : joined;
		if (!summary.failures.includes(clipped)) {
			summary.failures.push(clipped);
		}
	}
	return summary;
}

export function clipOutput(text: string, limit = OUTPUT_CLIP): string {
	if (text.length <= limit) {
		return text;
	}
	const head = Math.floor(limit * 0.4);
	return `${text.slice(0, head)}\n…[${text.length - limit} characters clipped]…\n${text.slice(text.length - (limit - head))}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The tool

export interface TestToolHost {
	root: string;
	listFiles(): Promise<SourceFile[]>;
	exists(relative: string): Promise<boolean>;
	read(relative: string): Promise<string | undefined>;
	/** Relative paths changed in this run or in the working tree. */
	changedFiles(): Promise<string[]>;
	run(argv: Argv, cwd: string, timeoutMs: number): Promise<{ exitCode: number; output: string }>;
	importersOf?: (file: string) => Promise<string[] | undefined>;
}

export interface TestToolResult {
	success: boolean;
	output: string;
}

/** Parses `git status --porcelain -z` into changed (not deleted) paths. */
export function parsePorcelain(text: string): string[] {
	const parts = text.split('\0');
	const out: string[] = [];
	for (let index = 0; index < parts.length; index++) {
		const entry = parts[index]!;
		if (entry.length < 4) {
			continue;
		}
		const status = entry.slice(0, 2);
		const file = entry.slice(3);
		if (/[RC]/.test(status)) {
			index++;
		}
		if (status.includes('D')) {
			continue;
		}
		out.push(file);
	}
	return out;
}

export async function runTestsTool(input: TestRunInput, host: TestToolHost): Promise<TestToolResult> {
	const pattern = validatePattern(input.pattern);
	if (pattern && typeof pattern !== 'string') {
		return { success: false, output: pattern.error };
	}
	const given = Array.isArray(input.files) ? input.files : [];
	if (given.length > 200) {
		return { success: false, output: 'run_tests accepts at most 200 files' };
	}
	const wantChanged = input.changed === true || (given.length === 0 && input.changed !== false && !pattern);
	let sources: string[] = [];
	for (const item of given) {
		const safe = typeof item === 'string' ? safeRelativePath(item) : undefined;
		if (!safe) {
			return { success: false, output: `run_tests refused ${JSON.stringify(item)}: files must be workspace-relative paths that do not start with "-"` };
		}
		sources.push(safe);
	}
	if (wantChanged) {
		sources.push(...(await host.changedFiles()).map(file => safeRelativePath(file)).filter((file): file is string => Boolean(file)));
	}
	sources = [...new Set(sources)];
	const files = await host.listFiles();
	const known = new Set(files.map(file => file.path));
	const fs: ProjectFs = { exists: host.exists, read: host.read };
	const header: string[] = [];

	// A pattern with no files runs the project's runner over the whole suite, filtered by test name.
	if (sources.length === 0 && pattern) {
		const first = files.find(file => JS_SOURCE.test(file.path) || PY_SOURCE.test(file.path) || file.path.endsWith('.go') || file.path.endsWith('.rs'));
		// Without a manifest only a test file shows which Python framework is used.
		const probe = first && PY_SOURCE.test(first.path) ? files.find(file => PY_SOURCE.test(file.path) && isTestPath(file.path) && !file.path.endsWith('__init__.py')) ?? first : first;
		const plan = probe ? await planRunner(probe.path, fs) : undefined;
		if (!plan) {
			return { success: false, output: 'run_tests found no test runner (package.json, pytest, go.mod or Cargo.toml) for this workspace.' };
		}
		return execute(host, [{ plan, tests: [], packages: [] }], pattern, header);
	}
	if (sources.length === 0) {
		return { success: false, output: 'No tests were run: there are no changed files. Pass files or a pattern.' };
	}

	const mapping = await mapTests({ files, changed: sources.filter(file => known.has(file) || isTestPath(file)), importersOf: host.importersOf });
	const missing = sources.filter(file => !known.has(file) && !isTestPath(file));
	if (missing.length > 0) {
		header.push(`Skipped (not found): ${missing.slice(0, 5).join(', ')}`);
	}
	// Rust and Go run by package or crate. Inline Rust tests have no file to name.
	const groups = new Map<string, { plan: RunnerPlan; tests: string[]; packages: string[] }>();
	const add = async (file: string, kind: 'test' | 'source'): Promise<void> => {
		const plan = await planRunner(file, fs);
		if (!plan) {
			return;
		}
		const key = `${plan.kind}:${plan.cwd}`;
		const group = groups.get(key) ?? { plan, tests: [], packages: [] };
		groups.set(key, group);
		const relative = plan.cwd ? file.slice(plan.cwd.length + 1) : file;
		if (plan.kind === 'go') {
			const dir = path.posix.dirname(relative);
			if (!group.packages.includes(dir === '.' ? '' : dir)) {
				group.packages.push(dir === '.' ? '' : dir);
			}
		} else if (plan.kind === 'cargo') {
			const match = /(?:^|\/)tests\/([^/]+)\.rs$/.exec(file);
			if (kind === 'test' && match && !group.tests.includes(match[1]!)) {
				group.tests.push(match[1]!);
			}
		} else if (kind === 'test' && !group.tests.includes(relative)) {
			group.tests.push(relative);
		}
	};
	for (const test of mapping.tests.slice(0, MAX_TEST_FILES)) {
		await add(test, 'test');
	}
	for (const source of sources) {
		if (source.endsWith('.rs') || source.endsWith('.go')) {
			await add(source, 'source');
		}
	}
	if (mapping.tests.length > MAX_TEST_FILES) {
		header.push(`Test files capped at ${MAX_TEST_FILES} of ${mapping.tests.length}.`);
	}
	const runnable = [...groups.values()].filter(group => group.tests.length > 0 || group.packages.length > 0 || group.plan.kind === 'cargo');
	if (runnable.length === 0 && mapping.tests.length > 0) {
		return { success: false, output: `No tests were run: ${mapping.tests.slice(0, 5).join(', ')} exists, but no test runner was found (package.json test script, go.mod or Cargo.toml). Use run_terminal with the project test command.` };
	}
	if (runnable.length === 0) {
		const names = mapping.unmapped.slice(0, 5).join(', ') || sources.slice(0, 5).join(', ');
		return { success: false, output: `No tests were run: no related test files were found for ${names}. Pass test files, or a pattern for a name filter.${header.length ? `\n${header.join('\n')}` : ''}` };
	}
	const mapped = mapping.tests.slice(0, MAX_TEST_FILES).map(test => `- ${test} (${mapping.reasons.get(test)})`);
	header.push(`Related tests:\n${mapped.join('\n') || '- (crate or package level)'}`);
	if (mapping.unmapped.length > 0) {
		header.push(`No test found for: ${mapping.unmapped.slice(0, 5).join(', ')}`);
	}
	return execute(host, runnable.slice(0, 3), pattern, header);
}

async function execute(
	host: TestToolHost,
	groups: Array<{ plan: RunnerPlan; tests: string[]; packages: string[] }>,
	pattern: string | undefined,
	header: string[],
): Promise<TestToolResult> {
	const blocks: string[] = [];
	let success = true;
	for (const group of groups) {
		const argv = buildTestArgv({ plan: group.plan, testFiles: group.tests, pattern, packages: group.packages });
		const cwd = group.plan.cwd;
		let result: { exitCode: number; output: string };
		try {
			result = await host.run(argv, cwd, DEFAULT_TIMEOUT_MS);
		} catch (error) {
			result = { exitCode: 1, output: error instanceof Error ? error.message : String(error) };
		}
		const summary = summarizeOutput(group.plan.kind, result.output);
		const timedOut = /\[timed out/.test(result.output);
		const ran = (summary.passed ?? 0) + (summary.failed ?? 0);
		const noneRan = summary.passed !== undefined && ran === 0;
		const ok = result.exitCode === 0 && !timedOut && !noneRan && !(summary.failed && summary.failed > 0);
		success &&= ok;
		const counts = [
			summary.failed !== undefined ? `${summary.failed} failed` : undefined,
			summary.passed !== undefined ? `${summary.passed} passed` : undefined,
			summary.skipped ? `${summary.skipped} skipped` : undefined,
		].filter(Boolean).join(', ');
		const lines = [
			`run_tests: ${group.plan.kind}${group.plan.packageManager ? ` via ${group.plan.packageManager}` : ''}${cwd ? ` in ${cwd}` : ''}`,
			`$ ${displayCommand(argv)}`,
			`Result: ${ok ? 'PASSED' : timedOut ? 'TIMED OUT' : noneRan ? 'NO TESTS RAN' : 'FAILED'}${counts ? `, ${counts}` : ''} (exit ${result.exitCode})`,
		];
		if (!ok && summary.failures.length > 0) {
			lines.push('First failures:', ...summary.failures.map((item, index) => `${index + 1}. ${item}`));
		}
		if (!ok) {
			lines.push('Output tail:', clipOutput(result.output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim(), 2_500));
		} else if (summary.passed === undefined && summary.failed === undefined) {
			lines.push('Output tail:', clipOutput(result.output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim(), 800));
		}
		blocks.push(lines.join('\n'));
	}
	return { success, output: `${blocks.join('\n\n')}${header.length > 0 ? `\n\n${header.join('\n')}` : ''}` };
}
