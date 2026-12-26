import { defaultCurve } from '../easing/index.js';

export function scrollTo(top, t) {
	return Math.round(top * defaultCurve(t));
}
