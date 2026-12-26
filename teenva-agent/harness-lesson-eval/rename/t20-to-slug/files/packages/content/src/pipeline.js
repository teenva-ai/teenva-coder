import { readFileSync } from 'node:fs';
import * as text from '../../text/src/index.js';

const pipelines = JSON.parse(readFileSync(new URL('../pipelines.json', import.meta.url), 'utf8'));

export function applyPipeline(name, value) {
	return pipelines[name].split('|').map(step => text[step]).filter(Boolean).reduce((current, step) => step(current), value);
}
