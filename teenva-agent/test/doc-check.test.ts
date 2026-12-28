import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addedOptions, DocCheck } from '../src/doc-check.ts';

const edit = (after: string, before = '', path = 'src/cli.ts') => ({ path, before, after });
const files = (all: Record<string, string>) => ({ topFiles: async () => Object.keys(all), read: async (file: string) => all[file] });
const JSON_FLAG = edit(`const json = argv.includes('--json');`, `const quiet = argv.includes('--quiet');`);

describe('options an edit adds', () => {
	it('are found in the ways programs read them', () => {
		for (const line of [`argv.includes('--json')`, `readFlag(argv, '--json')`, `if (arg === '--json') {`, `case '--json':`, `.option('--json', 'text')`, `usage: tool [--json] [--quiet]`]) {
			assert.ok(addedOptions([edit(line)]).includes('--json'), line);
		}
		assert.deepEqual(addedOptions([edit(`parser.add_argument("--limit", type=int)`, '', 'tool.py')]), ['--limit']);
		for (const line of [`os.getenv('APP_LIMIT', '5')`, `os.environ.get("APP_LIMIT")`, `os.environ["APP_LIMIT"]`, `process.env.APP_LIMIT`]) {
			assert.deepEqual(addedOptions([edit(line, '', 'a.py')]), ['APP_LIMIT'], line);
		}
	});

	it('leave out old ones, tests, system variables and options for another program', () => {
		assert.deepEqual(addedOptions([edit(`argv.includes('--json') && quiet`, `argv.includes('--json')`)]), []);
		assert.deepEqual(addedOptions([edit(`argv.includes('--json')`, '', 'test/cli.test.ts')]), []);
		assert.deepEqual(addedOptions([edit('help();', `out('teenva schedule --file a.json')`), edit(`{ flag: '--file', takes: '<path>' }`)]), []);
		assert.deepEqual(addedOptions([edit(`spawn('git', ['diff', '--no-color'])`)]), []);
		assert.deepEqual(addedOptions([edit(`process.env.HOME`)]), []);
	});
});

describe('the README question', () => {
	it('names the option and the file, once', async () => {
		const check = new DocCheck();
		const project = files({ 'README.md': '# Tool\nUse `tool run --json-lines`.' });
		assert.match(await check.finishNudge([JSON_FLAG], ['src/cli.ts'], project) ?? '', /`--json`.*`README\.md` does not mention it/);
		assert.equal(await check.finishNudge([JSON_FLAG], ['src/cli.ts'], project), undefined);
	});

	it('is not asked when it is documented, or when there is no README', async () => {
		assert.equal(await new DocCheck().finishNudge([JSON_FLAG], [], files({ 'README.md': 'Add `--json` for scripts.' })), undefined);
		assert.equal(await new DocCheck().finishNudge([JSON_FLAG], [], files({ 'package.json': '{}' })), undefined);
		assert.equal(await new DocCheck().finishNudge([JSON_FLAG], ['docs/cli.md'], files({ 'README.md': 'See docs.', 'docs/cli.md': '`--json`' })), undefined);
	});

	it('is not asked for other changes', async () => {
		assert.equal(await new DocCheck().finishNudge([edit('return a + b;', 'return a - b;')], [], files({ 'README.md': 'x' })), undefined);
	});
});
