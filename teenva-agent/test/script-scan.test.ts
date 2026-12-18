import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	ScriptLedger,
	detectScriptRuns,
	judgeScriptText,
	recordToolWrite,
	scriptRunBoundaryReason,
	terminalWrites,
} from '../src/script-ledger.ts';
import { languageForFile, languageForProgram, type ScanLang } from '../src/script-scan.ts';

const ROOT = '/home/dev/app';
const ROOTS = [ROOT];
const options = { home: '/home/dev' };

type Row = [name: string, lang: ScanLang | 'shell', code: string, blocked: boolean];

function judge(lang: ScanLang | 'shell', code: string, scriptPath = `${ROOT}/tools/gen`): string | undefined {
	return judgeScriptText({ roots: ROOTS, lang, code, name: 'gen', scriptPath, cwd: ROOT, options });
}

const ROWS: Row[] = [
	// Python
	['py open w outside', 'python', "open('/home/dev/x.txt', 'w').write('x')", true],
	['py open w keyword mode outside', 'python', "open('/etc/x', mode='w')", true],
	['py open append home', 'python', "open(os.path.expanduser('~/notes.txt'), 'a')", true],
	['py open w inside absolute', 'python', "open('/home/dev/app/out.txt', 'w').write('x')", false],
	['py open w relative', 'python', "open('out/result.txt', 'w').write('x')", false],
	['py open read outside', 'python', "print(open('/etc/hosts').read())", false],
	['py open rb outside', 'python', "data = open('/etc/hosts', 'rb').read()", false],
	['py rmtree outside', 'python', "import shutil\nshutil.rmtree('/home/dev/other')", true],
	['py rmtree dotdot', 'python', "import shutil\nshutil.rmtree('../other')", true],
	['py rmtree inside', 'python', "import shutil\nshutil.rmtree('build')", false],
	['py os.remove outside', 'python', "import os\nos.remove('/tmp/a')", true],
	['py os.remove inside', 'python', "import os\nos.remove('tmp/a')", false],
	['py makedirs outside', 'python', "os.makedirs('/opt/data', exist_ok=True)", true],
	['py pathlib write_text outside', 'python', "from pathlib import Path\nPath('/home/dev/x.txt').write_text('x')", true],
	['py pathlib write_text inside', 'python', "from pathlib import Path\nPath('notes/x.txt').write_text('x')", false],
	['py pathlib home', 'python', "from pathlib import Path\nPath.home().joinpath('x').write_text('x')", true],
	['py pathlib / home', 'python', "from pathlib import Path\n(Path.home() / 'x').write_text('x')", true],
	['py os.system rm outside', 'python', "import os\nos.system('rm -rf /home/dev/other')", true],
	['py os.system mkdir outside', 'python', "import os\nos.system('mkdir /opt/x')", true],
	['py os.system echo', 'python', "import os\nos.system('echo hello')", false],
	['py os.system mkdir inside', 'python', "import os\nos.system('mkdir -p out')", false],
	['py subprocess list rm outside', 'python', "import subprocess\nsubprocess.run(['rm', '-rf', '/home/dev/other'])", true],
	['py subprocess str rm outside', 'python', "import subprocess\nsubprocess.run('rm -rf /home/dev/other', shell=True)", true],
	['py subprocess ls', 'python', "import subprocess\nsubprocess.run(['ls', '-la'])", false],
	['py dynamic target', 'python', "import sys\nopen(sys.argv[1], 'w').write('x')", true],
	['py dynamic rmtree', 'python', "import shutil, sys\nshutil.rmtree(sys.argv[1])", true],
	['py root from __file__', 'python', "import os\nroot = os.path.dirname(os.path.abspath(__file__))\nopen(os.path.join(root, 'out.txt'), 'w').write('x')", false],
	['py cwd join', 'python', "import os\nout = os.path.join(os.getcwd(), 'out')\nos.makedirs(out, exist_ok=True)", false],
	['py tmp write blocked like the shell guard', 'python', "import tempfile, os\nopen(os.path.join(tempfile.gettempdir(), 'a.txt'), 'w')", true],
	['py f-string inside', 'python', "name = 'a'\nopen(f'out/{name}.txt', 'w')", false],
	['py print only', 'python', "print(sum(range(10)))", false],
	['py comment mentions rm', 'python', "# shutil.rmtree('/etc')\nprint(1)", false],
	['py string mentions open', 'python', "print(\"open('/etc/x', 'w')\")", false],
	// Node
	['node writeFileSync outside', 'node', "const fs = require('fs');\nfs.writeFileSync('/home/dev/x.txt', 'x');", true],
	['node writeFileSync inside', 'node', "const fs = require('fs');\nfs.writeFileSync('out.txt', 'x');", false],
	['node rmSync outside', 'node', "fs.rmSync('/home/dev/other', { recursive: true });", true],
	['node rmSync dotdot', 'node', "fs.rmSync('../other', { recursive: true });", true],
	['node mkdirSync outside', 'node', "fs.mkdirSync('/opt/x', { recursive: true });", true],
	['node mkdirSync __dirname', 'node', "const path = require('path');\nfs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });", false],
	['node cwd join', 'node', "fs.writeFileSync(path.join(process.cwd(), 'a.txt'), 'x');", false],
	['node homedir', 'node', "fs.writeFileSync(path.join(os.homedir(), '.x'), 'x');", true],
	['node tmpdir blocked like the shell guard', 'node', "fs.writeFileSync(path.join(os.tmpdir(), 'a'), 'x');", true],
	['node execSync rm outside', 'node', "require('child_process').execSync('rm -rf /home/dev/other');", true],
	['node execSync ls', 'node', "const { execSync } = require('child_process');\nexecSync('ls -la');", false],
	['node spawnSync argv rm', 'node', "spawnSync('rm', ['-rf', '/home/dev/other']);", true],
	['node dynamic target', 'node', "fs.writeFileSync(process.argv[2], 'x');", true],
	['node readFileSync outside', 'node', "const t = fs.readFileSync('/etc/hosts', 'utf8');\nconsole.log(t);", false],
	['node console only', 'node', "console.log([1, 2, 3].map(x => x * 2));", false],
	['node template inside', 'node', "const name = 'a';\nfs.writeFileSync(`out/${name}.json`, '{}');", false],
	['node appendFileSync outside', 'node', "fs.appendFileSync('/var/log/x', 'x');", true],
	['node renameSync out', 'node', "fs.renameSync('a.txt', '/home/dev/a.txt');", true],
	// Ruby
	['rb File.write outside', 'ruby', "File.write('/home/dev/x.txt', 'x')", true],
	['rb File.write inside', 'ruby', "File.write('out.txt', 'x')", false],
	['rb File.open w outside', 'ruby', "File.open('/etc/x', 'w') { |f| f.puts 'x' }", true],
	['rb File.open read', 'ruby', "File.open('/etc/hosts') { |f| puts f.read }", false],
	['rb FileUtils.rm_rf outside', 'ruby', "FileUtils.rm_rf('/home/dev/other')", true],
	['rb system rm outside', 'ruby', "system('rm -rf /home/dev/other')", true],
	['rb puts only', 'ruby', "puts 1 + 2", false],
	// Perl
	['pl open > outside', 'perl', "open(my $fh, '>', '/home/dev/x.txt') or die;", true],
	['pl open < read', 'perl', "open(my $fh, '<', '/etc/hosts') or die;", false],
	['pl unlink outside', 'perl', "unlink('/home/dev/x.txt');", true],
	['pl unlink inside', 'perl', "unlink('out.txt');", false],
	['pl system rm outside', 'perl', "system('rm -rf /home/dev/other');", true],
	['pl print only', 'perl', "print \"hi\\n\";", false],
	// PHP
	['php file_put_contents outside', 'php', "<?php file_put_contents('/home/dev/x.txt', 'x');", true],
	['php file_put_contents inside', 'php', "<?php file_put_contents('out.txt', 'x');", false],
	['php unlink outside', 'php', "<?php unlink('/etc/x');", true],
	['php fopen w outside', 'php', "<?php $f = fopen('/home/dev/x', 'w');", true],
	['php fopen r', 'php', "<?php $f = fopen('/etc/hosts', 'r');", false],
	['php shell_exec rm outside', 'php', "<?php shell_exec('rm -rf /home/dev/other');", true],
	['php echo only', 'php', "<?php echo 'hi';", false],
];

describe('script scan: judgeScriptText', () => {
	for (const [name, lang, code, blocked] of ROWS) {
		it(`${blocked ? 'blocks' : 'allows'}: ${name}`, () => {
			const reason = judge(lang, code);
			if (blocked) {
				assert.ok(reason, `expected a block for: ${code}`);
				assert.match(reason, /^Blocked: script gen/);
				assert.match(reason, /workspace|inside|run them themselves/);
			} else {
				assert.equal(reason, undefined, `unexpected block: ${reason}`);
			}
		});
	}

	it('names the offending call and line', () => {
		const reason = judge('python', "print('start')\nimport shutil\nshutil.rmtree('/home/dev/other')\n")!;
		assert.match(reason, /shutil\.rmtree/);
		assert.match(reason, /line 3/);
		assert.match(reason, /literal path inside the workspace/);
	});

	it('judges shell script text through the command guard', () => {
		assert.match(judge('shell', '#!/bin/bash\nset -e\nmkdir -p /home/dev/other\n')!, /Blocked: script gen/);
		assert.equal(judge('shell', '#!/bin/bash\nset -e\nmkdir -p build\necho done > build/log.txt\n'), undefined);
	});

	it('does not read heredoc bodies of a shell script as commands', () => {
		assert.equal(judge('shell', 'cat > notes.md <<EOF\nrm -rf /home/dev/other\nEOF\n'), undefined);
	});
});

describe('script scan: language detection', () => {
	it('maps programs and files to languages', () => {
		assert.equal(languageForProgram('python3'), 'python');
		assert.equal(languageForProgram('/usr/bin/node'), 'node');
		assert.equal(languageForProgram('ruby'), 'ruby');
		assert.equal(languageForProgram('perl'), 'perl');
		assert.equal(languageForProgram('php'), 'php');
		assert.equal(languageForProgram('make'), undefined);
		assert.equal(languageForFile('x.sh', ''), 'shell');
		assert.equal(languageForFile('x', '#!/usr/bin/env python3'), 'python');
		assert.equal(languageForFile('x.txt', 'hello'), undefined);
	});
});

describe('script ledger: file tools and terminal writes', () => {
	it('records create_file for scripts only and keys by absolute path', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/a.sh`, content: 'echo hi' }, ROOT);
		recordToolWrite(ledger, 'copilot_createFile', JSON.stringify({ filePath: 'b.py', content: 'print(1)' }), ROOT);
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/notes.md`, content: '# hi' }, ROOT);
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/run`, content: '#!/usr/bin/env python3\nprint(1)' }, ROOT);
		assert.equal(ledger.get(`${ROOT}/a.sh`)?.text, 'echo hi');
		assert.equal(ledger.get(`${ROOT}/b.py`)?.text, 'print(1)');
		assert.equal(ledger.get(`${ROOT}/notes.md`), undefined);
		assert.ok(ledger.get(`${ROOT}/run`));
	});

	it('records edit fragments as partial and patches', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'replace_string_in_file', { filePath: `${ROOT}/x.js`, oldString: 'a', newString: 'fs.rmSync("/x")' }, ROOT);
		recordToolWrite(ledger, 'replace_string_in_file', { filePath: `${ROOT}/y.md`, oldString: 'a', newString: 'b' }, ROOT);
		recordToolWrite(ledger, 'multi_replace_string_in_file', { replacements: [{ filePath: `${ROOT}/z.rb`, newString: 'puts 1' }] }, ROOT);
		recordToolWrite(ledger, 'apply_patch', { input: '*** Begin Patch\n*** Add File: p.py\n+import os\n+os.remove("/x")\n*** Update File: q.sh\n@@\n-old\n+rm -rf /x\n*** End Patch' }, ROOT);
		assert.equal(ledger.get(`${ROOT}/x.js`)?.partial, true);
		assert.equal(ledger.get(`${ROOT}/y.md`), undefined);
		assert.ok(ledger.get(`${ROOT}/z.rb`));
		assert.equal(ledger.get(`${ROOT}/p.py`)?.text, 'import os\nos.remove("/x")');
		assert.equal(ledger.get(`${ROOT}/p.py`)?.partial, false);
		assert.equal(ledger.get(`${ROOT}/q.sh`)?.partial, true);
	});

	it('is bounded by entry count and size', () => {
		const ledger = new ScriptLedger(3, 10);
		for (let i = 0; i < 5; i++) {
			ledger.set(`${ROOT}/s${i}.sh`, 'x'.repeat(50));
		}
		assert.equal(ledger.size, 3);
		assert.equal(ledger.get(`${ROOT}/s0.sh`), undefined);
		assert.equal(ledger.get(`${ROOT}/s4.sh`)?.text.length, 10);
	});

	it('parses heredoc, echo, printf and tee writes', () => {
		const heredoc = terminalWrites("cat > x.sh <<'EOF'\necho a\nrm -rf /y\nEOF\n", ROOT);
		assert.deepEqual(heredoc.map(w => [w.file, w.text]), [[`${ROOT}/x.sh`, 'echo a\nrm -rf /y']]);
		const append = terminalWrites('cat >> x.sh <<EOF\nmore\nEOF', ROOT);
		assert.equal(append[0]?.append, true);
		const echo = terminalWrites("echo 'rm -rf /y' > x.sh", ROOT);
		assert.equal(echo[0]?.text, 'rm -rf /y\n');
		const printf = terminalWrites("printf 'a\\nb\\n' > sub/x.sh", ROOT);
		assert.equal(printf[0]?.file, `${ROOT}/sub/x.sh`);
		assert.equal(printf[0]?.text, 'a\nb\n');
		const tee = terminalWrites("echo 'x' | tee y.sh", ROOT);
		assert.equal(tee[0]?.file, `${ROOT}/y.sh`);
		const teeDoc = terminalWrites('tee z.sh <<EOF\nz\nEOF', ROOT);
		assert.equal(teeDoc[0]?.file, `${ROOT}/z.sh`);
		const reversed = terminalWrites('cat <<EOF > w.sh\nw\nEOF', ROOT);
		assert.equal(reversed[0]?.file, `${ROOT}/w.sh`);
		const cd = terminalWrites("cd sub && cat > q.sh <<'EOF'\nq\nEOF", ROOT);
		assert.equal(cd[0]?.file, `${ROOT}/sub/q.sh`);
	});
});

describe('script scan: run detection', () => {
	const cases: [string, string[]][] = [
		['bash x.sh', ['x.sh']],
		['sh x.sh arg', ['x.sh']],
		['zsh -e x.sh', ['x.sh']],
		['./x.sh', ['./x.sh']],
		['source x.sh', ['x.sh']],
		['. ./x.sh', ['./x.sh']],
		['python x.py', ['x.py']],
		['python3 -u x.py --flag', ['x.py']],
		['node x.js', ['x.js']],
		['ruby x.rb', ['x.rb']],
		['perl x.pl', ['x.pl']],
		['php x.php', ['x.php']],
		['cd sub && ./x.sh', ['./x.sh']],
		['FOO=1 python x.py', ['x.py']],
		['python -m pytest', []],
		['bash -c "echo hi"', []],
		['ls -la', []],
		['npm test', []],
	];
	for (const [command, files] of cases) {
		it(`detects ${JSON.stringify(command)}`, () => {
			const runs = detectScriptRuns(command, ROOT).filter(r => r.kind === 'file').map(r => r.display);
			assert.deepEqual(runs, files);
		});
	}

	it('detects inline programs and cd-relative files', () => {
		const inline = detectScriptRuns("python -c 'print(1)'", ROOT);
		assert.deepEqual(inline.map(r => r.kind === 'inline' ? r.lang : r.kind), ['python']);
		assert.equal(detectScriptRuns("node -e 'x'", ROOT)[0]?.kind, 'inline');
		assert.equal(detectScriptRuns("perl -e 'x'", ROOT)[0]?.kind, 'inline');
		assert.equal(detectScriptRuns("ruby -e 'x'", ROOT)[0]?.kind, 'inline');
		const sub = detectScriptRuns('cd sub && ./x.sh', ROOT)[0]!;
		assert.equal(sub.kind === 'file' && sub.file, `${ROOT}/sub/x.sh`);
	});

	it('does not read a heredoc body as a command', () => {
		assert.deepEqual(detectScriptRuns("cat > a.sh <<'EOF'\npython evil.py\nEOF\n", ROOT), []);
	});
});

describe('script scan: scriptRunBoundaryReason', () => {
	const deps = (ledger: ScriptLedger, files: Record<string, string> = {}) => ({
		ledger, options, readFile: (file: string) => files[file],
	});
	const run = (command: string, d: ReturnType<typeof deps>, cwd = ROOT) => scriptRunBoundaryReason(ROOTS, command, cwd, d);

	it('blocks a script created with a tool and then run', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/clean.sh`, content: '#!/bin/bash\nrm -rf /home/dev/other\n' }, ROOT);
		assert.match(run('bash clean.sh', deps(ledger))!, /script clean\.sh/);
		assert.match(run('./clean.sh', deps(ledger))!, /Blocked/);
		assert.match(run('cd . && sh clean.sh', deps(ledger))!, /Blocked/);
	});

	it('allows a script that only touches the workspace', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/build.sh`, content: 'mkdir -p out\necho ok > out/log\n' }, ROOT);
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/gen.py`, content: "open('out/a.txt', 'w').write('x')\n" }, ROOT);
		assert.equal(run('bash build.sh', deps(ledger)), undefined);
		assert.equal(run('python3 gen.py', deps(ledger)), undefined);
	});

	it('blocks a python script written by the model', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/wipe.py`, content: "import shutil\nshutil.rmtree('/home/dev/other')\n" }, ROOT);
		assert.match(run('python wipe.py', deps(ledger))!, /shutil\.rmtree/);
	});

	it('judges a heredoc script in the same command', () => {
		const ledger = new ScriptLedger();
		const command = "cat > x.sh <<'EOF'\nmkdir -p /opt/x\nEOF\nbash x.sh";
		assert.match(run(command, deps(ledger))!, /script x\.sh/);
		assert.equal(run("cat > x.sh <<'EOF'\nmkdir -p out\nEOF\nbash x.sh", deps(ledger)), undefined);
	});

	it('judges a heredoc script written by an earlier command', () => {
		const ledger = new ScriptLedger();
		const { recordTerminalWrites } = { recordTerminalWrites: (command: string) => { for (const w of terminalWrites(command, ROOT)) { ledger.set(w.file, w.text); } } };
		recordTerminalWrites("echo 'rm -rf /home/dev/other' > x.sh");
		assert.match(run('bash x.sh', deps(ledger))!, /Blocked/);
	});

	it('does not scan an existing script the model did not write', () => {
		const files = { [`${ROOT}/scripts/build.js`]: "fs.rmSync('/home/dev/other')", [`${ROOT}/x.sh`]: 'rm -rf /home/dev/other' };
		const ledger = new ScriptLedger();
		assert.equal(run('node scripts/build.js', deps(ledger, files)), undefined);
		assert.equal(run('bash x.sh', deps(ledger, files)), undefined);
		assert.equal(run('python -m pytest tests', deps(ledger, files)), undefined);
	});

	it('reads the whole file from disk when the model only edited part of it', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'replace_string_in_file', { filePath: `${ROOT}/s.sh`, oldString: 'a', newString: 'echo hi' }, ROOT);
		const files = { [`${ROOT}/s.sh`]: 'rm -rf /home/dev/other\necho hi' };
		assert.match(run('bash s.sh', deps(ledger, files))!, /Blocked/);
		assert.equal(run('bash s.sh', deps(ledger, {})), undefined);
	});

	it('judges inline programs', () => {
		const ledger = new ScriptLedger();
		assert.match(run("python -c \"import shutil; shutil.rmtree('/home/dev/other')\"", deps(ledger))!, /python -c/);
		assert.match(run("node -e \"require('fs').rmSync('/home/dev/other',{recursive:true})\"", deps(ledger))!, /Blocked/);
		assert.equal(run("python -c 'print(1+1)'", deps(ledger)), undefined);
		assert.equal(run("node -e 'console.log(1)'", deps(ledger)), undefined);
	});

	it('uses the terminal cwd for relative scripts', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/sub/m.sh`, content: 'mkdir ../../x' }, ROOT);
		assert.match(run('cd sub && ./m.sh', deps(ledger))!, /Blocked/);
	});

	it('is off when disabled', () => {
		const ledger = new ScriptLedger();
		recordToolWrite(ledger, 'create_file', { filePath: `${ROOT}/clean.sh`, content: 'rm -rf /home/dev/other' }, ROOT);
		assert.equal(run('bash clean.sh', { ...deps(ledger), enabled: false }), undefined);
	});
});
