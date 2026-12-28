import path from 'node:path';
import { detectPackageManager, isTestPath, parsePackageJson, planRunner, type ProjectFs } from './test-tool.ts';

/** The project's own check commands for a changed file, so a nudge can name one that exists. */
export interface ProjectChecks {
	/** False when neither a manifest nor a Python test was found, so there is nothing to run. */
	hasManifest: boolean;
	/** Folder of the commands relative to the workspace root, '' for the root. */
	cwd: string;
	test?: string;
	typecheck?: string;
	build?: string;
}

const MANIFESTS = ['package.json', 'pyproject.toml', 'setup.py', 'pytest.ini', 'requirements.txt', 'Cargo.toml', 'go.mod', 'Makefile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'Gemfile', 'tsconfig.json'];
const TYPECHECK_SCRIPTS = ['typecheck', 'type-check', 'check-types', 'tsc'];
/** The script `npm init` writes. It only fails. */
const NO_TESTS = /no test specified/i;

/** Looks from the changed file up to the workspace root. Paths are relative to the root and use `/`. */
export async function findProjectChecks(changedFiles: readonly string[], fs: ProjectFs): Promise<ProjectChecks> {
	const checks: ProjectChecks = { hasManifest: false, cwd: '' };
	const file = changedFiles.find(name => !isTestPath(name)) ?? changedFiles[0];
	if (!file) {
		return checks;
	}
	const dirs: string[] = [];
	for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
		dirs.push(dir === '.' ? '' : dir);
		if (dir === '.' || dir === '/' || dir === '..') {
			break;
		}
	}
	const at = (dir: string, name: string) => dir ? `${dir}/${name}` : name;
	const exists = async (name: string) => (await Promise.all(dirs.map(dir => fs.exists(at(dir, name))))).some(Boolean);
	checks.hasManifest = (await Promise.all(MANIFESTS.map(exists))).some(Boolean);
	const runner = checks.hasManifest || file.endsWith('.py') ? await planRunner(file, fs) : undefined;
	if (runner?.guessed) {
		const python = await pythonTests(file, dirs, fs);
		return python ? { hasManifest: true, ...python } : checks;
	}
	if (runner) {
		checks.cwd = runner.cwd;
		const fixed: Partial<Record<typeof runner.kind, string>> = { pytest: 'python3 -m pytest', unittest: 'python3 -m unittest', go: 'go test ./...', cargo: 'cargo test' };
		checks.test = fixed[runner.kind];
	}
	if (/\.(?:[cm]?[jt]sx?|vue|svelte)$/i.test(file)) {
		for (const dir of dirs) {
			const pkg = parsePackageJson(await fs.read(at(dir, 'package.json')) ?? '');
			if (!pkg) {
				continue;
			}
			// Another folder's commands would run in the wrong place, so all of them come from one package.
			const locks = new Set<string>();
			for (const name of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock']) {
				if (await exists(name)) {
					locks.add(name);
				}
			}
			const manager = detectPackageManager(name => locks.has(name));
			const script = (name: string) => typeof pkg.scripts?.[name] === 'string' ? pkg.scripts[name] as string : '';
			checks.cwd = dir;
			checks.test = undefined;
			if (script('test') && !NO_TESTS.test(script('test'))) {
				// Plain `vitest` waits for file changes in a terminal and never ends.
				checks.test = /\bvitest\b/.test(script('test')) && !/\brun\b/.test(script('test')) ? 'npx vitest run' : `${manager} ${manager === 'bun' ? 'run ' : ''}test`;
			}
			const typecheck = TYPECHECK_SCRIPTS.find(name => script(name) && !/--watch|\s-w\b/.test(script(name)));
			checks.typecheck = typecheck ? `${manager} run ${typecheck}` : await fs.exists(at(dir, 'tsconfig.json')) && await exists('node_modules/.bin/tsc') ? 'npx tsc --noEmit' : undefined;
			checks.build = script('build') && !/--watch|\s-w\b/.test(script('build')) ? `${manager} run build` : undefined;
			if (checks.test || checks.typecheck || checks.build) {
				break;
			}
		}
	}
	return checks;
}

const PYTHON_TEST = /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/;

/** The test command of a Python project without a manifest. Its tests are found by their names. */
async function pythonTests(file: string, dirs: readonly string[], fs: ProjectFs): Promise<{ cwd: string; test: string } | undefined> {
	const base = path.posix.basename(file, '.py');
	for (const dir of dirs) {
		const beside = PYTHON_TEST.test(file) ? file : `${dir ? `${dir}/` : ''}test_${base}.py`;
		const single = await fs.exists(beside) ? beside : undefined;
		for (const folder of ['tests', 'test'].map(name => dir ? `${dir}/${name}` : name)) {
			const test = (await fs.filesIn?.(folder) ?? []).find(name => PYTHON_TEST.test(name));
			const plan = test ? await planRunner(test, fs) : undefined;
			if (plan) {
				const inside = plan.cwd ? path.posix.relative(plan.cwd, folder) : folder;
				return { cwd: plan.cwd, test: plan.kind === 'pytest' ? `python3 -m pytest ${inside}` : `python3 -m unittest discover -s ${inside}` };
			}
		}
		if (single) {
			const plan = await planRunner(single, fs);
			return { cwd: '', test: `python3 -m ${plan?.kind === 'pytest' ? 'pytest' : 'unittest'} ${single}` };
		}
	}
	return undefined;
}

/** The project's test command with its folder, or undefined when it has none. */
export function testCommandText(checks: ProjectChecks): string | undefined {
	return checks.test ? `the related tests with \`${checks.test}\`${checks.cwd ? ` in ${checks.cwd}` : ''}` : undefined;
}

/** What the nudge tells the model to run, narrowest first. Undefined when no command was found. */
export function projectCheckHint(checks: ProjectChecks, hasErrorTool: boolean): string | undefined {
	const command = checks.test ? `the related tests with \`${checks.test}\`` : checks.typecheck ? `\`${checks.typecheck}\`` : checks.build ? `\`${checks.build}\`` : undefined;
	if (!command) {
		return undefined;
	}
	const where = checks.cwd ? ` in ${checks.cwd}` : '';
	return hasErrorTool ? `get_errors on those files, then ${command}${where}` : `${command}${where}`;
}
