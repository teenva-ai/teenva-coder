import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractImports } from '../src/code-index/intelligence.ts';

describe('extractImports', () => {
	it('never records a span with line breaks as a module specifier', () => {
		// A string literal that mentions `require (` is not an import; the pattern used to run on to the next quote.
		const source = [
			"import { a } from './a';",
			'function parse(line: string) {',
			"	if (line.startsWith('require (')) {",
			'		inBlock = true;',
			'		continue;',
			'	}',
			"	if (inBlock && line === ')') {",
			'		return;',
			'	}',
			'}',
		].join('\n');
		const found = extractImports('src/x.ts', source, 'typescript');
		assert.ok(found.every(entry => !/[\r\n]/.test(entry.imported)), JSON.stringify(found));
		assert.ok(found.some(entry => entry.imported === './a'));
	});
});
