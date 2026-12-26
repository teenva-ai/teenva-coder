import { curves } from '../easing/index.js';

export function grow(bars, t) {
	const { easeSoft: ease } = curves;
	return bars.map(height => height * ease(t));
}
