import { readFileSync } from 'node:fs';
import { renderText } from '../render.js';

export function brokenExamples() {
	const text = readFileSync(new URL('../../docs/helpers.md', import.meta.url), 'utf8');
	return text.split('\n').filter(line => line.includes(' => ')).filter(line => {
		const [example, result] = line.trim().split(' => ');
		return renderText(example, {}) !== result;
	});
}
