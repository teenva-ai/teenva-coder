import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDoubleQuoted, parseShell, ShellParseError, type Simple } from '../src/shell-parse.ts';

const first = (source: string): Simple => {
	const command = parseShell(source).items[0]!.pipeline.commands[0]!;
	assert.equal(command.kind, 'simple');
	return command as Simple;
};

describe('shell parser', () => {
	it('splits lists, pipelines, and operators', () => {
		const script = parseShell('a && b || c; d | e & f\ng');
		assert.deepEqual(script.items.map(item => item.op), ['&&', '||', ';', '&', ';', '']);
		assert.equal(script.items[2]!.pipeline.commands.length, 1);
		assert.equal(script.items[3]!.pipeline.commands.length, 2);
	});

	it('joins quoting and escapes into one word', () => {
		const word = first('r""m \\rm "a b" \'c d\'').words;
		assert.equal(word[0]!.parts.map(p => p.t === 'lit' ? p.text : '?').join(''), 'rm');
		assert.equal(word[1]!.parts.map(p => p.t === 'lit' ? p.text : '?').join(''), 'rm');
		assert.equal(word[2]!.parts[0]!.t === 'lit' && word[2]!.parts[0]!.text, 'a b');
		assert.equal(word.length, 4);
	});

	it('reads variables, ${VAR:-default}, $(...), backticks, and arithmetic', () => {
		const words = first('echo $A ${B:-x} $(pwd) `id` $((1+2)) "$C"').words;
		assert.deepEqual(words.slice(1).map(w => w.parts[0]!.t), ['var', 'var', 'cmd', 'cmd', 'dyn', 'var']);
		const braced = words[2]!.parts[0]!;
		assert.ok(braced.t === 'var' && braced.op === ':-' && braced.arg === 'x');
	});

	it('reads assignments before the command', () => {
		const command = first('A=1 B+=2 npm test');
		assert.deepEqual(command.assigns.map(a => [a.name, a.append]), [['A', false], ['B', true]]);
		assert.equal(command.words.length, 2);
	});

	it('reads redirects and here-doc bodies', () => {
		const command = first('cat > out.txt 2>&1 <<EOF\nline $X\nEOF\n');
		assert.deepEqual(command.redirects.map(r => r.op), ['>', '>&', '<<']);
		assert.equal(command.redirects[2]!.body, 'line $X\n');
		const quoted = first("cat <<'EOF'\n$X\nEOF\n");
		assert.equal(quoted.redirects[0]!.bodyQuoted, true);
	});

	it('reads subshells, groups, if, for, while, case, [[ ]], and functions', () => {
		const kinds = (source: string) => parseShell(source).items.map(item => item.pipeline.commands[0]!.kind);
		assert.deepEqual(kinds('(cd a; ls); { a; b; }'), ['subshell', 'group']);
		assert.deepEqual(kinds('if a; then b; elif c; then d; else e; fi'), ['cond']);
		assert.deepEqual(kinds('for f in a b; do echo $f; done; while a; do b; done'), ['for', 'cond']);
		assert.deepEqual(kinds('case $x in a|b) echo 1;; *) echo 2;; esac'), ['case']);
		assert.deepEqual(kinds('[[ -f a && $(pwd) ]]'), ['test']);
		assert.deepEqual(kinds('f() { echo hi; }; function g { ls; }'), ['group', 'group']);
	});

	it('reads process substitution and ANSI-C quotes', () => {
		assert.equal(first('diff <(ls a) <(ls b)').words[1]!.parts[0]!.t, 'proc');
		const word = first("echo $'a\\x41\\n'").words[1]!;
		assert.ok(word.parts[0]!.t === 'lit' && word.parts[0]!.text === 'aA\n');
	});

	it('skips comments but not # inside words', () => {
		assert.equal(first('echo a#b # comment').words.length, 2);
	});

	it('throws ShellParseError on broken input', () => {
		for (const source of ['echo "abc', 'echo $(ls', 'if a; then b', '(ls', 'echo ${A', 'for (( i=0; i<3; i++ )); do a; done']) {
			assert.throws(() => parseShell(source), ShellParseError, source);
		}
	});

	it('bounds nesting depth and size', () => {
		assert.throws(() => parseShell(`${'$('.repeat(30)}ls${')'.repeat(30)}`), ShellParseError);
		assert.throws(() => parseShell('a'.repeat(300_000)), ShellParseError);
	});

	it('parses double-quoted text', () => {
		const word = parseDoubleQuoted('a $B $(pwd)');
		assert.deepEqual(word.parts.map(p => p.t), ['lit', 'var', 'lit', 'cmd']);
	});
});
