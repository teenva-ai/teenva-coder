import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { classifyTerminalCommand, findNewWorkspaceFiles, restoreSideEffectWarning, sideEffectsOf } from '../src/side-effects.ts';

describe('terminal side effect classification', () => {
	const cases: Array<[string, string | undefined]> = [
		['npm install left-pad', 'package'],
		['npm i', 'package'],
		['pnpm add -D vitest', 'package'],
		['yarn add react', 'package'],
		['pip install -r requirements.txt', 'package'],
		['python3 -m pip install requests', 'package'],
		['poetry add httpx', 'package'],
		['cargo add serde', 'package'],
		['go get github.com/x/y', 'package'],
		['go mod tidy', 'package'],
		['sudo apt-get install -y jq', 'package'],
		['cd app && npm ci', 'package'],
		['npx prisma migrate dev', 'migration'],
		['python manage.py migrate', 'migration'],
		['alembic upgrade head', 'migration'],
		['rails db:migrate', 'migration'],
		['make', 'build'],
		['make install', 'build'],
		['cargo build --release', 'build'],
		['npm run build', 'generator'],
		['npm run generate:api', 'generator'],
		['npx create-vite my-app', 'generator'],
		['protoc --go_out=. a.proto', 'generator'],
		['git commit -m "x"', 'git'],
		['git checkout -b feature', 'git'],
		['git push origin main', 'git'],
		['echo hi > out.txt', 'file-change'],
		['cat a >> b.log', 'file-change'],
		['curl -o x.tgz https://example.com/x.tgz', 'file-change'],
		['sed -i s/a/b/ f.txt', 'file-change'],
		['rm -rf build', 'file-change'],
		['docker compose up -d', 'container'],
		['psql -f schema.sql', 'database'],
	];
	for (const [command, kind] of cases) {
		it(`${command} -> ${kind}`, () => {
			assert.equal(classifyTerminalCommand(command), kind);
		});
	}

	const readOnly = ['ls -la', 'cat package.json', 'git status', 'git diff HEAD', 'git log --oneline', 'npm test', 'npm run test', 'npm run lint', 'pytest -q', 'tsc --noEmit -p .', 'node --test test/*.test.ts', 'echo "a > b"', 'npm ls', 'cargo test', 'grep -rn foo src 2>&1', 'ls > /dev/null', 'make --dry-run', 'pip list', 'go test ./...', 'python script.py'];
	for (const command of readOnly) {
		it(`${command} is not a side effect`, () => {
			assert.equal(classifyTerminalCommand(command), undefined);
		});
	}

	it('finds the effect in a compound command', () => {
		assert.equal(classifyTerminalCommand('npm test && npm install axios'), 'package');
		assert.equal(classifyTerminalCommand('FOO=1 pnpm add zod; echo done'), 'package');
	});

	it('sideEffectsOf keeps order, drops reads and repeats', () => {
		const effects = sideEffectsOf([
			{ command: 'ls' },
			{ command: 'npm install a', cwd: '/r' },
			{ command: 'npm install a', cwd: '/r' },
			{ command: 'git commit -am x' },
			{ command: ' ' },
		]);
		assert.deepEqual(effects.map(effect => [effect.kind, effect.command]), [['package', 'npm install a'], ['git', 'git commit -am x']]);
	});
});

describe('restore side effect warning', () => {
	it('names the commands that were not reverted', () => {
		const text = restoreSideEffectWarning({ restored: 3, root: '/repo', runs: [{ command: 'npm install left-pad', cwd: '/repo' }, { command: 'ls' }, { command: 'python manage.py migrate', cwd: '/repo/api' }] }) ?? '';
		assert.match(text, /^Restored 3 files\. These terminal commands ran after the checkpoint and were NOT reverted:/);
		assert.match(text, /- npm install left-pad \(package change, in \.\)/);
		assert.match(text, /python manage\.py migrate \(migration, in api\)/);
		assert.doesNotMatch(text, /- ls/);
	});

	it('is silent when only read commands ran and no file appeared', () => {
		assert.equal(restoreSideEffectWarning({ restored: 2, runs: [{ command: 'ls' }, { command: 'npm test' }] }), undefined);
		assert.equal(restoreSideEffectWarning({ restored: 2 }), undefined);
	});

	it('caps the list and singularises one file', () => {
		const runs = Array.from({ length: 12 }, (_, index) => ({ command: `npm install pkg${index}` }));
		const text = restoreSideEffectWarning({ restored: 1, runs }) ?? '';
		assert.match(text, /^Restored 1 file\./);
		assert.match(text, /pkg7/);
		assert.doesNotMatch(text, /pkg8\b/);
		assert.match(text, /and 4 more/);
	});

	it('lists new files and says they were left in place', () => {
		const text = restoreSideEffectWarning({ restored: 1, root: '/repo', newFiles: ['/repo/gen/api.ts'] }) ?? '';
		assert.match(text, /^Restored 1 file\.\nThese files appeared after the checkpoint and were left in place/);
		assert.match(text, /- gen\/api\.ts/);
	});
});

describe('new file scan', () => {
	it('finds fresh files that are not in the snapshot and skips ignored folders', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'side-effects-'));
		try {
			await mkdir(path.join(root, 'src'), { recursive: true });
			await mkdir(path.join(root, 'node_modules/pkg'), { recursive: true });
			await mkdir(path.join(root, 'dist'), { recursive: true });
			await writeFile(path.join(root, 'old.txt'), 'old');
			const past = new Date(Date.now() - 3_600_000);
			await utimes(path.join(root, 'old.txt'), past, past);
			const since = Date.now() - 1000;
			await writeFile(path.join(root, 'src/generated.ts'), 'x');
			await writeFile(path.join(root, 'src/snapshotted.ts'), 'x');
			await writeFile(path.join(root, 'node_modules/pkg/index.js'), 'x');
			await writeFile(path.join(root, 'dist/out.js'), 'x');
			const found = await findNewWorkspaceFiles(root, { since, snapshot: new Set([path.join(root, 'src/snapshotted.ts')]) });
			assert.deepEqual(found.map(file => path.relative(root, file)), ['src/generated.ts']);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it('stops at the file cap', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'side-effects-'));
		try {
			const since = Date.now() - 1000;
			for (let index = 0; index < 8; index++) {
				await writeFile(path.join(root, `f${index}.txt`), 'x');
			}
			const found = await findNewWorkspaceFiles(root, { since, snapshot: new Set(), maxFiles: 3 });
			assert.equal(found.length, 3);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
