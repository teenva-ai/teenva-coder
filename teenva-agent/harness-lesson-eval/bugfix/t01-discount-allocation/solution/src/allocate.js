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
	const exact = weights.map(weight => (total * weight) / weightSum);
	const shares = exact.map(Math.floor);
	const order = exact.map((_, index) => index).sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]));
	const missing = total - sum(shares);
	for (let i = 0; i < missing; i++) {
		shares[order[i]] += 1;
	}
	return shares;
}
