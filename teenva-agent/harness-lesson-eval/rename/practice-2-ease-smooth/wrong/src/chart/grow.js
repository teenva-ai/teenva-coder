import { curves } from '../easing/index.js';

export function grow(bars, t) {
	const { easeSmooth: ease } = curves;
	return bars.map(height => height * ease(t));
}
