import { run } from './run.js';

export function runBatch(context, script) {
	return script.split('\n').map(line => line.trim()).filter(Boolean).map(line => run(context, line.split(/\s+/)));
}
