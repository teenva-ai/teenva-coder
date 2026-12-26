import { defaults } from './defaults.js';
import { merge } from './merge.js';
import { presetFor } from './presets.js';

/** The settings for an environment. `overrides` win over the preset, which wins over the defaults. */
export function loadConfig(environment, overrides = {}) {
	const base = merge(structuredClone(defaults), structuredClone(presetFor(environment)));
	return merge(base, overrides);
}
