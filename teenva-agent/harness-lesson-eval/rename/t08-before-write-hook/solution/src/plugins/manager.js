import signature from '../../extensions/signature.mjs';
import { audit } from './audit.js';
import { macros } from './macros.js';
import { stats } from './stats.js';
import { Timestamps } from './timestamps.js';
import { trim } from './trim.js';

export const HOOKS = ['beforeWrite', 'afterSave', 'beforeRemove', 'afterRemove'];

export function createManager(extra = []) {
	const plugins = [trim, macros(), signature, new Timestamps(() => 1000), audit(), stats(), ...extra];
	return {
		plugins,
		call(hook, note) {
			return plugins.reduce((current, plugin) => plugin[hook]?.(current) ?? current, note);
		},
	};
}
