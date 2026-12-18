import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * A checkpoint snapshots files. Commands the agent ran in the terminal can change much more: installed packages,
 * migrated databases, generated files, git state. Restoring the files does not undo any of that. This module finds
 * those commands and the files they left, so the restore can say what was NOT reverted. It never deletes anything.
 */

export interface TerminalRun {
	command: string;
	cwd?: string;
}

export type SideEffectKind = 'package' | 'migration' | 'build' | 'generator' | 'git' | 'file-change' | 'container' | 'database';

export interface SideEffect extends TerminalRun {
	kind: SideEffectKind;
}

const KIND_LABEL: Record<SideEffectKind, string> = {
	package: 'package change',
	migration: 'migration',
	build: 'build output',
	generator: 'generated files',
	git: 'git state',
	'file-change': 'file change',
	container: 'container',
	database: 'database',
};

/** Removes quoted text so `echo "a > b"` does not look like a redirect. Keeps the quotes so word splits stay. */
function withoutQuotes(command: string): string {
	return command.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""');
}

/** Splits on `&&`, `||`, `;`, `|` and newlines, outside quotes. */
function segments(command: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const char = command[i];
		if (quote) {
			current += char;
			if (char === '\\' && quote === '"' && i + 1 < command.length) {
				current += command[++i];
			} else if (char === quote) {
				quote = undefined;
			}
			continue;
		}
		if (char === '"' || char === '\'') {
			quote = char;
			current += char;
			continue;
		}
		if (char === ';' || char === '\n' || char === '|' || (char === '&' && command[i + 1] === '&')) {
			if (char === '|' && command[i + 1] === '|' || char === '&') {
				i++;
			}
			parts.push(current);
			current = '';
			continue;
		}
		current += char;
	}
	parts.push(current);
	return parts.map(part => part.trim()).filter(part => part.length > 0);
}

/** Drops leading `VAR=x`, `sudo`, `time`, `env` and `nohup`, so the real program is first. */
function programWords(segment: string): string[] {
	const words = segment.split(/\s+/).filter(word => word.length > 0);
	while (words.length > 0 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || /^(?:sudo|time|env|nohup|command|exec)$/.test(words[0]))) {
		words.shift();
	}
	return words;
}

const GIT_WRITES = /^(?:add|commit|checkout|switch|reset|merge|rebase|pull|push|stash|clean|restore|cherry-pick|apply|am|rm|mv|tag|branch|revert|fetch|init|clone|submodule|worktree|config|gc)$/;
const NPM_RUN_GENERATES = /^(?:build|generate|gen|codegen|compile|migrate|db:.*|seed|setup|bootstrap|prepare|dist|bundle|prebuild|postinstall|install-deps)\b/i;
const PACKAGE_MANAGER_WRITES: Record<string, RegExp> = {
	npm: /^(?:i|install|add|ci|uninstall|remove|rm|update|upgrade|link|unlink|rebuild|dedupe|prune|init|audit)$/,
	pnpm: /^(?:i|install|add|remove|rm|uninstall|update|up|upgrade|link|unlink|rebuild|dedupe|prune|import)$/,
	yarn: /^(?:install|add|remove|up|upgrade|upgrade-interactive|link|unlink|import|dedupe|set)$/,
	bun: /^(?:i|install|add|remove|rm|update|upgrade|link|unlink)$/,
	pip: /^(?:install|uninstall)$/,
	pip3: /^(?:install|uninstall)$/,
	poetry: /^(?:add|install|remove|update|lock|self)$/,
	uv: /^(?:add|remove|sync|lock|pip|tool|venv|python)$/,
	pipenv: /^(?:install|uninstall|update|lock|sync)$/,
	conda: /^(?:install|remove|uninstall|update|create|env)$/,
	mamba: /^(?:install|remove|uninstall|update|create)$/,
	gem: /^(?:install|uninstall|update)$/,
	bundle: /^(?:install|add|remove|update)$/,
	composer: /^(?:install|require|remove|update|dump-autoload)$/,
	cargo: /^(?:add|install|remove|uninstall|update|fetch|vendor)$/,
	go: /^(?:get|install|mod|generate|work)$/,
	dotnet: /^(?:add|restore|new|tool|publish)$/,
	apt: /^(?:install|remove|purge|upgrade|dist-upgrade|autoremove|update)$/,
	'apt-get': /^(?:install|remove|purge|upgrade|dist-upgrade|autoremove|update)$/,
	dnf: /^(?:install|remove|upgrade|update|erase)$/,
	yum: /^(?:install|remove|upgrade|update|erase)$/,
	apk: /^(?:add|del|upgrade|update)$/,
	brew: /^(?:install|uninstall|remove|upgrade|update|tap|untap|reinstall)$/,
	pacman: /^-S.*$|^-R.*$/,
	snap: /^(?:install|remove|refresh)$/,
	flatpak: /^(?:install|uninstall|update)$/,
};

function firstSubcommand(words: string[]): string | undefined {
	for (const word of words.slice(1)) {
		if (!word.startsWith('-')) {
			return word;
		}
	}
	return undefined;
}

function redirectTargets(segment: string): string[] {
	const text = withoutQuotes(segment);
	const targets: string[] = [];
	for (const match of text.matchAll(/(?<![<>=&0-9-])(?:\d?>>?|&>>?)\s*(?!&)([^\s;|&<>]+)/g)) {
		const target = match[1];
		if (target && target !== '""' && !/^\/dev\/(?:null|stdout|stderr|tty)$/.test(target)) {
			targets.push(target);
		}
	}
	return targets;
}

/** The side-effect kind of one pipeline segment, or undefined when it only reads or tests. */
function classifySegment(segment: string): SideEffectKind | undefined {
	const words = programWords(segment);
	if (words.length === 0) {
		return undefined;
	}
	const program = path.basename(words[0]);
	const sub = firstSubcommand(words);
	const rest = words.slice(1).join(' ');
	const lower = program.toLowerCase();

	if (lower === 'git') {
		return sub && GIT_WRITES.test(sub) ? 'git' : undefined;
	}
	if (/^python[\d.]*$/.test(lower) && words[1] === '-m') {
		const module = words[2];
		if (module === 'pip' || module === 'pipx') {
			return /\b(?:install|uninstall)\b/.test(rest) ? 'package' : undefined;
		}
		if (module === 'venv' || module === 'virtualenv') {
			return 'package';
		}
		if (module === 'alembic' || /\bmigrate\b/.test(rest)) {
			return 'migration';
		}
		if (module === 'grpc_tools.protoc') {
			return 'generator';
		}
		return undefined;
	}
	if (/^python[\d.]*$/.test(lower) && /\bmanage\.py\b/.test(rest) || lower === 'django-admin') {
		if (/\b(?:migrate|makemigrations|loaddata|flush|collectstatic|startproject|startapp)\b/.test(rest)) {
			return /\b(?:startproject|startapp|makemigrations|collectstatic)\b/.test(rest) ? 'generator' : 'migration';
		}
		return undefined;
	}
	if ((lower === 'npm' || lower === 'pnpm' || lower === 'yarn' || lower === 'bun') && sub) {
		if (sub === 'run' || sub === 'run-script') {
			const script = words.slice(1).filter(word => !word.startsWith('-'))[1];
			return script && NPM_RUN_GENERATES.test(script) ? 'generator' : undefined;
		}
		if (sub === 'exec' || sub === 'dlx') {
			return classifyRunner(words.slice(words.indexOf(sub) + 1).filter(word => !word.startsWith('-')));
		}
		if (/^(?:build|generate|migrate)$/.test(sub)) {
			return 'generator';
		}
	}
	if (lower === 'npx' || lower === 'bunx' || lower === 'pnpx') {
		return classifyRunner(words.slice(1).filter(word => !word.startsWith('-')));
	}
	if (lower === 'cargo' && (sub === 'build' || sub === 'doc' || sub === 'run' || sub === 'test')) {
		return sub === 'build' || sub === 'doc' ? 'build' : undefined;
	}
	const manager = PACKAGE_MANAGER_WRITES[lower];
	if (manager) {
		if (lower === 'pacman') {
			return manager.test(words[1] ?? '') ? 'package' : undefined;
		}
		if (lower === 'go' && sub === 'mod') {
			const action = words.slice(1).filter(word => !word.startsWith('-'))[1];
			return action && /^(?:tidy|download|vendor|edit|init)$/.test(action) ? 'package' : undefined;
		}
		if (lower === 'go' && (sub === 'generate' || sub === 'work')) {
			return 'generator';
		}
		if (lower === 'uv' && sub === 'pip') {
			return 'package';
		}
		if (lower === 'npm' && sub === 'audit') {
			return /\bfix\b/.test(rest) ? 'package' : undefined;
		}
		if ((lower === 'conda' || lower === 'mamba') && sub === 'env') {
			return /\b(?:create|update|remove)\b/.test(rest) ? 'package' : undefined;
		}
		return sub && manager.test(sub) ? 'package' : undefined;
	}
	if (lower === 'make' || lower === 'gmake' || lower === 'cmake' || lower === 'ninja' || lower === 'mvn' || lower === 'gradle' || lower === './gradlew' || lower === 'bazel' || lower === 'meson') {
		return /^(?:-n|--dry-run|--version|-h|--help)$/.test(words[1] ?? '') || /\b(?:test|check|lint)\b/.test(rest) && lower !== 'make' && lower !== 'gmake' ? undefined : 'build';
	}
	if (/^(?:prisma|drizzle-kit|alembic|knex|sequelize|typeorm|flyway|liquibase|goose|migrate|dbmate|sqitch|atlas)$/.test(lower)) {
		return /\b(?:migrate|db|push|upgrade|downgrade|up|down|seed|drop|reset|deploy|generate|init)\b/.test(rest) ? 'migration' : undefined;
	}
	if ((lower === 'rails' || lower === 'rake' || lower === 'bin/rails') && /\b(?:db:|generate|g\b|new\b|destroy)/.test(rest)) {
		return /\bdb:/.test(rest) ? 'migration' : 'generator';
	}
	if (/^(?:psql|mysql|mariadb|sqlite3|mongosh|mongo|redis-cli|clickhouse-client|sqlcmd)$/.test(lower)) {
		return 'database';
	}
	if (/^(?:docker|podman|docker-compose|nerdctl)$/.test(lower)) {
		const action = lower === 'docker-compose' ? sub : sub === 'compose' ? words.slice(1).filter(word => !word.startsWith('-'))[1] : sub;
		return action && /^(?:build|run|up|pull|push|rm|rmi|create|start|stop|down|volume|network|exec|cp|commit|tag|prune|load|import)$/.test(action) ? 'container' : undefined;
	}
	if (/^(?:protoc|buf|openapi-generator|openapi-generator-cli|swagger-codegen|graphql-codegen|plop|yo|cookiecutter|cargo-generate|sqlc|ent|gqlgen|wire|mockgen|stringer|bindgen|cbindgen|ng|nest|nx|vue|vite|create-react-app|create-next-app|create-vite|create-t3-app)$/.test(lower)) {
		if (/^(?:ng|nest|nx|vue|vite)$/.test(lower)) {
			return /^(?:generate|g|new|create|add|build)$/.test(sub ?? '') ? 'generator' : undefined;
		}
		return 'generator';
	}
	if (/^(?:tsc)$/.test(lower)) {
		return /--noEmit\b|--help\b|--version\b|\s-v\b/.test(` ${rest}`) ? undefined : /\b(?:--build|-b|--outDir|--declaration)\b/.test(rest) ? 'build' : undefined;
	}
	if (/^(?:rm|mv|cp|touch|mkdir|rmdir|ln|chmod|chown|truncate|dd|install|patch|unzip|7z|zip|rsync|wget|shred)$/.test(lower)) {
		return 'file-change';
	}
	if (lower === 'tar') {
		return /(?:^|\s)-?[a-zA-Z]*[xc][a-zA-Z]*f?|--extract|--create/.test(rest) ? 'file-change' : undefined;
	}
	if (lower === 'curl') {
		return /(?:^|\s)(?:-o|-O|--output|--remote-name)\b/.test(rest) ? 'file-change' : undefined;
	}
	if (lower === 'sed' || lower === 'perl') {
		return /(?:^|\s)-[a-zA-Z]*i/.test(rest) ? 'file-change' : undefined;
	}
	if (lower === 'tee') {
		return words.slice(1).some(word => !word.startsWith('-') && !/^\/dev\//.test(word)) ? 'file-change' : undefined;
	}
	return undefined;
}

/** `npx <tool> ...`, `pnpm dlx <tool> ...`: a generator, a migration tool, or a package that writes files. */
function classifyRunner(args: string[]): SideEffectKind | undefined {
	const tool = (args[0] ?? '').replace(/@[^/]*$/, '');
	if (!tool) {
		return undefined;
	}
	if (/^(?:create-|degit$|giget$|plop$|yo$|ng$|nest$|nx$|@angular\/cli|@nestjs\/cli|openapi-typescript|graphql-codegen|@graphql-codegen\/cli|typeorm|prisma|drizzle-kit|knex|sequelize|sequelize-cli)/.test(tool) || /^(?:create)\b/.test(tool)) {
		return /^(?:prisma|drizzle-kit|knex|sequelize|sequelize-cli|typeorm)$/.test(tool) ? 'migration' : 'generator';
	}
	return undefined;
}

/** What one terminal command changes outside the snapshotted files, or undefined when it looks read-only. */
export function classifyTerminalCommand(command: string): SideEffectKind | undefined {
	let found: SideEffectKind | undefined;
	for (const segment of segments(command)) {
		const kind = classifySegment(segment);
		if (kind && kind !== 'file-change') {
			return kind;
		}
		if (kind) {
			found = kind;
		}
		if (!found && redirectTargets(segment).length > 0) {
			found = 'file-change';
		}
	}
	return found;
}

/** The runs that can have changed something a file checkpoint does not hold, in the order they ran. */
export function sideEffectsOf(runs: readonly TerminalRun[]): SideEffect[] {
	const effects: SideEffect[] = [];
	const seen = new Set<string>();
	for (const run of runs) {
		const command = run.command.trim();
		if (!command) {
			continue;
		}
		const kind = classifyTerminalCommand(command);
		if (!kind) {
			continue;
		}
		const key = `${run.cwd ?? ''}\u0000${command}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		effects.push({ command, cwd: run.cwd, kind });
	}
	return effects;
}

const COMMAND_CAP = 120;
const DEFAULT_LISTED = 8;

function shortCommand(command: string): string {
	const flat = command.replace(/\s+/g, ' ').trim();
	return flat.length > COMMAND_CAP ? `${flat.slice(0, COMMAND_CAP - 3)}...` : flat;
}

export interface RestoreReportInput {
	restored: number;
	runs?: readonly TerminalRun[];
	/** Files that appeared in the workspace after the checkpoint and are not in it. They were left in place. */
	newFiles?: readonly string[];
	/** Paths in lists are shown relative to this root. */
	root?: string;
	maxListed?: number;
}

function relativeTo(root: string | undefined, file: string): string {
	if (!root) {
		return file;
	}
	const relative = path.relative(root, file);
	if (relative === '') {
		return '.';
	}
	return !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : file;
}

/**
 * The warning shown after a restore, or undefined when nothing outside the files could have changed.
 * Example: "Restored 3 files. These terminal commands ran after the checkpoint and were NOT reverted: ...".
 */
export function restoreSideEffectWarning(input: RestoreReportInput): string | undefined {
	const effects = sideEffectsOf(input.runs ?? []);
	const newFiles = input.newFiles ?? [];
	if (effects.length === 0 && newFiles.length === 0) {
		return undefined;
	}
	const max = Math.max(1, input.maxListed ?? DEFAULT_LISTED);
	const noun = input.restored === 1 ? '1 file' : `${input.restored} files`;
	const parts: string[] = [];
	if (effects.length > 0) {
		const lines = effects.slice(0, max).map(effect => `- ${shortCommand(effect.command)} (${KIND_LABEL[effect.kind]}${effect.cwd ? `, in ${relativeTo(input.root, effect.cwd)}` : ''})`);
		if (effects.length > max) {
			lines.push(`- ... and ${effects.length - max} more`);
		}
		parts.push(`Restored ${noun}. These terminal commands ran after the checkpoint and were NOT reverted:\n${lines.join('\n')}\nInstalled packages, migrations, generated files and git changes stay as they are. Undo them by hand if you need to.`);
	} else {
		parts.push(`Restored ${noun}.`);
	}
	if (newFiles.length > 0) {
		const listed = newFiles.slice(0, max).map(file => `- ${relativeTo(input.root, file)}`);
		if (newFiles.length > max) {
			listed.push(`- ... and ${newFiles.length - max} more`);
		}
		parts.push(`These files appeared after the checkpoint and were left in place (nothing outside the snapshot is deleted):\n${listed.join('\n')}`);
	}
	return parts.join('\n');
}

const SCAN_IGNORED = new Set(['node_modules', 'dist', 'out', 'build', '.git', '.hg', '.svn', '.next', '.nuxt', '.turbo', '.cache', 'coverage', '__pycache__', '.venv', 'venv', 'target', '.gradle', '.idea', '.vscode-test']);

export interface NewFileScanOptions {
	/** Files that were in the snapshot, as absolute paths. They are never reported. */
	snapshot: ReadonlySet<string>;
	/** Epoch milliseconds of the checkpoint. A file counts as new when it was created or changed after this. */
	since: number;
	maxFiles?: number;
	maxEntries?: number;
	maxDepth?: number;
}

/**
 * Bounded scan for files created after the checkpoint that the snapshot does not hold. Skips dependency, build and
 * VCS folders. Reads only metadata, never file text. Stops at `maxEntries` directory entries, so a huge tree cannot
 * stall a restore.
 */
export async function findNewWorkspaceFiles(root: string, options: NewFileScanOptions): Promise<string[]> {
	const maxFiles = options.maxFiles ?? 20;
	const maxEntries = options.maxEntries ?? 4000;
	const maxDepth = options.maxDepth ?? 6;
	const found: string[] = [];
	let entries = 0;
	const walk = async (dir: string, depth: number): Promise<void> => {
		if (found.length >= maxFiles || entries >= maxEntries || depth > maxDepth) {
			return;
		}
		let names;
		try {
			names = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		names.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of names) {
			if (found.length >= maxFiles || entries >= maxEntries) {
				return;
			}
			entries++;
			const full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) {
				continue;
			}
			if (entry.isDirectory()) {
				if (!SCAN_IGNORED.has(entry.name)) {
					await walk(full, depth + 1);
				}
				continue;
			}
			if (!entry.isFile() || options.snapshot.has(full)) {
				continue;
			}
			try {
				const info = await stat(full);
				// The earlier of birth and modification time: a copied-in old file has a new birth time but an old
				// modification time, and an old file that was only edited has an old birth time.
				const created = info.birthtimeMs > 0 ? Math.min(info.birthtimeMs, info.mtimeMs) : info.mtimeMs;
				if (created >= options.since) {
					found.push(full);
				}
			} catch {
				continue;
			}
		}
	};
	await walk(root, 0);
	return found;
}
