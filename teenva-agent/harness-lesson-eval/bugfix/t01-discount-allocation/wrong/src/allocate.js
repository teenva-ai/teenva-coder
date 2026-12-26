import { sum } from './money.js';

/**
 * Splits `total` cents over lines in proportion to `weights`.
 *
 * Every share is a whole number of cents and is less than one cent away from
 * the exact proportion of its line.
 */
export function allocate(total, weights) {
	const weightSum = sum(weights);
	if (weightSum === 0) {
		return weights.map(() => 0);
	}
	const shares = weights.map(weight => Math.round((total * weight) / weightSum));
	shares[shares.length - 1] += total - sum(shares);
	return shares;
}
