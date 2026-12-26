import { curves } from '../easing/index.js';

export function valueAt({ from, to, curve = 'linear' }, t) {
	const ease = curves[`ease${curve[0].toUpperCase()}${curve.slice(1)}`] ?? curves.easeLinear;
	return from + (to - from) * ease(t);
}
