import { presetClient } from '../http/preset.js';

export function suggestClient(settings) {
	const overrides = {};
	if (settings.slowNetwork) overrides.deadline = 800;
	return presetClient('fast', overrides);
}
