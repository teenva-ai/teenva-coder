/** Mean pooling and L2 normalize for the Scavenge sentence embedding. */

export function meanPool(hidden: Float32Array, attention: readonly number[], dims: number): number[] {
	const tokens = attention.length;
	const out = new Array<number>(dims).fill(0);
	let count = 0;
	for (let token = 0; token < tokens; token++) {
		if (!attention[token]) {
			continue;
		}
		count++;
		const offset = token * dims;
		for (let dim = 0; dim < dims; dim++) {
			out[dim] += hidden[offset + dim] ?? 0;
		}
	}
	if (count === 0) {
		return out;
	}
	for (let dim = 0; dim < dims; dim++) {
		out[dim] /= count;
	}
	return l2(out);
}

export function l2(vector: number[]): number[] {
	let norm = 0;
	for (const value of vector) {
		norm += value * value;
	}
	norm = Math.sqrt(norm);
	if (norm === 0) {
		return vector.map(() => 0);
	}
	return vector.map(value => value / norm);
}

export function cosine(left: readonly number[], right: readonly number[]): number {
	const n = Math.min(left.length, right.length);
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;
	for (let index = 0; index < n; index++) {
		dot += left[index] * right[index];
		leftNorm += left[index] * left[index];
		rightNorm += right[index] * right[index];
	}
	if (leftNorm === 0 || rightNorm === 0) {
		return 0;
	}
	return dot / Math.sqrt(leftNorm * rightNorm);
}
