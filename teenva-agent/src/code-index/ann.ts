/**
 * Pure-JS approximate nearest-neighbour index for the local vector store.
 *
 * Why not sqlite-vec: it is a per-platform native loadable extension, `node:sqlite` only loads extensions when the
 * database is opened with `allowExtension`, and nothing in this repository or the editor's bundled runtime ships the
 * binary. A native dependency that cannot load inside the editor is worse than none, so the index is typed arrays.
 *
 * Layout (cosine on unit vectors, so score = dot product):
 *  - every vector is stored once as int8 codes plus one float scale (max |x| / 127): 4x smaller than float32;
 *  - up to `ivfMinRows` live rows are scanned flat (still int8, no SQL, no blob decoding);
 *  - above that an IVF index (spherical k-means cells, trained lazily on a sample) restricts the scan to the few
 *    cells nearest the query ("multi-probe");
 *  - the caller re-scores the returned candidates with the exact float32 vectors.
 *
 * Writes are incremental: removals tombstone a slot, additions append and join their nearest cell, so a save in the
 * editor never forces a retrain. The index is retrained only when it has drifted a lot from the trained size.
 */

export interface AnnOptions {
	dims: number;
	/**
	 * Below this many live rows the scan is flat (exact up to int8 rounding). Default: the row count where a flat scan
	 * costs roughly 10 ms, `max(4000, 32e6 / dims)`: 62k rows at 512 dims, 12.5k at 2560.
	 */
	ivfMinRows?: number;
	/** Train IVF cells in time slices instead of blocking the first query that needs them. Default false. */
	background?: boolean;
	/** Minimum cells to probe. Default `max(6, 12% of nlist)`. */
	nprobe?: number;
	/** Candidates to scan at least before probing stops, as a multiple of `want`. Default 12. */
	minCandidateFactor?: number;
}

export interface AnnCandidate {
	id: number;
	/** Approximate (int8) dot product. Re-score with the float vector before trusting it. */
	score: number;
}

export interface QuantizedVector {
	codes: Int8Array;
	scale: number;
}

/** Symmetric per-vector int8 quantization. A zero vector gets scale 0. */
export function quantizeInt8(vector: ArrayLike<number>): QuantizedVector {
	const dims = vector.length;
	let max = 0;
	for (let index = 0; index < dims; index++) {
		const value = Math.abs(vector[index]);
		if (value > max) {
			max = value;
		}
	}
	const codes = new Int8Array(dims);
	if (max === 0) {
		return { codes, scale: 0 };
	}
	const inverse = 127 / max;
	for (let index = 0; index < dims; index++) {
		codes[index] = Math.round(vector[index] * inverse);
	}
	return { codes, scale: max / 127 };
}

export class AnnIndex {
	readonly dims: number;
	private readonly ivfMinRows: number;
	private readonly nprobeOption?: number;
	private readonly minCandidateFactor: number;
	private readonly background: boolean;
	private pending?: Promise<void>;
	private readonly scratch: Float32Array;

	private capacity = 0;
	private used = 0;
	private liveCount = 0;
	private codes = new Int8Array(0);
	private scales = new Float32Array(0);
	private ids = new Int32Array(0);
	private alive = new Uint8Array(0);
	private cellOf = new Int32Array(0);
	private readonly slotOfId = new Map<number, number>();

	private centroids?: Float32Array;
	private nlist = 0;
	private cells: number[][] = [];
	private trainedRows = 0;

	constructor(options: AnnOptions) {
		this.dims = options.dims;
		this.ivfMinRows = options.ivfMinRows ?? Math.max(4_000, Math.ceil(32_000_000 / options.dims));
		this.background = options.background ?? false;
		this.scratch = new Float32Array(options.dims);
		this.nprobeOption = options.nprobe;
		this.minCandidateFactor = options.minCandidateFactor ?? 12;
	}

	get size(): number {
		return this.liveCount;
	}

	get usesIvf(): boolean {
		return this.centroids !== undefined;
	}

	get cellCount(): number {
		return this.nlist;
	}

	/** Approximate resident size in bytes. */
	get bytes(): number {
		return this.codes.byteLength + this.scales.byteLength + this.ids.byteLength + this.alive.byteLength + this.cellOf.byteLength;
	}

	has(id: number): boolean {
		return this.slotOfId.has(id);
	}

	add(id: number, vector: ArrayLike<number>): void {
		if (vector.length !== this.dims) {
			return;
		}
		const { codes, scale } = quantizeInt8(vector);
		this.addQuantized(id, codes, scale);
	}

	addQuantized(id: number, codes: Int8Array, scale: number): void {
		if (codes.length !== this.dims) {
			return;
		}
		if (this.slotOfId.has(id)) {
			this.remove(id);
		}
		this.grow(this.used + 1);
		const slot = this.used++;
		this.codes.set(codes, slot * this.dims);
		this.scales[slot] = scale;
		this.ids[slot] = id;
		this.alive[slot] = 1;
		this.cellOf[slot] = -1;
		this.slotOfId.set(id, slot);
		this.liveCount++;
		if (this.centroids) {
			const cell = this.nearestCell(slot);
			this.cellOf[slot] = cell;
			this.cells[cell].push(slot);
		}
	}

	remove(id: number): boolean {
		const slot = this.slotOfId.get(id);
		if (slot === undefined) {
			return false;
		}
		this.slotOfId.delete(id);
		this.alive[slot] = 0;
		this.liveCount--;
		return true;
	}

	/** Share of slots that are tombstones. The owner drops and rebuilds the index when this gets high. */
	get deadRatio(): number {
		return this.used === 0 ? 0 : (this.used - this.liveCount) / this.used;
	}

	/**
	 * The `want` best approximate matches for a unit-length query. Flat below `ivfMinRows`, IVF multi-probe above.
	 * `probes` overrides the cell count for one call (used by the benchmark to chart the recall/latency curve).
	 */
	search(query: ArrayLike<number>, want: number, probes?: number): AnnCandidate[] {
		if (query.length !== this.dims || this.liveCount === 0 || want <= 0) {
			return [];
		}
		const q = query instanceof Float32Array ? query : Float32Array.from(query as ArrayLike<number>);
		if (this.liveCount >= this.ivfMinRows) {
			if (this.background) {
				// Never stall a query on training: scan flat (exact enough, slower) until the cells are ready.
				if (!this.centroids || this.drifted()) {
					void this.warm();
				}
			} else if (!this.centroids || this.drifted()) {
				this.train();
			}
		}
		const top = new TopK(want);
		if (!this.centroids || this.liveCount < this.ivfMinRows) {
			for (let slot = 0; slot < this.used; slot++) {
				if (this.alive[slot] === 1) {
					top.push(slot, this.dot(q, slot));
				}
			}
			return this.finish(top);
		}
		const order = this.rankCells(q);
		const minProbe = Math.min(this.nlist, probes ?? this.nprobeOption ?? Math.max(6, Math.ceil(this.nlist * 0.12)));
		const minCandidates = probes ? 0 : Math.max(want * this.minCandidateFactor, 600);
		let scanned = 0;
		for (let rank = 0; rank < order.length; rank++) {
			if (rank >= minProbe && scanned >= minCandidates) {
				break;
			}
			const members = this.cells[order[rank]];
			for (let index = 0; index < members.length; index++) {
				const slot = members[index];
				if (this.alive[slot] === 1) {
					top.push(slot, this.dot(q, slot));
					scanned++;
				}
			}
		}
		return this.finish(top);
	}

	/** Force (re)training now, blocking. Normally lazy. Returns the milliseconds it took. */
	train(): number {
		const started = Date.now();
		for (const step of this.trainSteps()) {
			void step;
		}
		return Date.now() - started;
	}

	/**
	 * Train the IVF cells in time slices of about 12 ms so the editor's event loop keeps running. Resolves when the
	 * cells are installed (immediately when they are current or there are too few rows). Concurrent calls share one run.
	 */
	warm(): Promise<void> {
		if (this.liveCount < this.ivfMinRows || (this.centroids && !this.drifted())) {
			return Promise.resolve();
		}
		if (this.pending) {
			return this.pending;
		}
		const steps = this.trainSteps();
		this.pending = new Promise<void>(resolve => {
			const pump = () => {
				const deadline = Date.now() + 12;
				while (Date.now() < deadline) {
					if (steps.next().done) {
						this.pending = undefined;
						resolve();
						return;
					}
				}
				setTimeout(pump, 0);
			};
			setTimeout(pump, 0);
		});
		return this.pending;
	}

	private finish(top: TopK): AnnCandidate[] {
		return top.sorted().map(item => ({ id: this.ids[item.slot], score: item.score }));
	}

	private grow(needed: number): void {
		if (needed <= this.capacity) {
			return;
		}
		const next = Math.max(needed, Math.ceil(this.capacity * 1.5), 256);
		const codes = new Int8Array(next * this.dims);
		codes.set(this.codes.subarray(0, this.used * this.dims));
		this.codes = codes;
		this.scales = copyInto(new Float32Array(next), this.scales, this.used);
		this.ids = copyInto(new Int32Array(next), this.ids, this.used);
		this.alive = copyInto(new Uint8Array(next), this.alive, this.used);
		this.cellOf = copyInto(new Int32Array(next), this.cellOf, this.used);
		this.capacity = next;
	}

	private dot(query: Float32Array, slot: number): number {
		const dims = this.dims;
		const codes = this.codes;
		const base = slot * dims;
		let sum0 = 0;
		let sum1 = 0;
		let sum2 = 0;
		let sum3 = 0;
		let index = 0;
		const end = dims - (dims % 4);
		for (; index < end; index += 4) {
			sum0 += query[index] * codes[base + index];
			sum1 += query[index + 1] * codes[base + index + 1];
			sum2 += query[index + 2] * codes[base + index + 2];
			sum3 += query[index + 3] * codes[base + index + 3];
		}
		for (; index < dims; index++) {
			sum0 += query[index] * codes[base + index];
		}
		return (sum0 + sum1 + sum2 + sum3) * this.scales[slot];
	}

	private centroidDot(query: Float32Array, cell: number): number {
		const dims = this.dims;
		const centroids = this.centroids!;
		const base = cell * dims;
		let sum = 0;
		for (let index = 0; index < dims; index++) {
			sum += query[index] * centroids[base + index];
		}
		return sum;
	}

	private rankCells(query: Float32Array): number[] {
		const scores = new Float32Array(this.nlist);
		const order = new Array<number>(this.nlist);
		for (let cell = 0; cell < this.nlist; cell++) {
			scores[cell] = this.centroidDot(query, cell);
			order[cell] = cell;
		}
		order.sort((left, right) => scores[right] - scores[left]);
		return order;
	}

	private nearestCell(slot: number): number {
		const dims = this.dims;
		const decoded = this.scratch;
		const scale = this.scales[slot];
		const base = slot * dims;
		for (let index = 0; index < dims; index++) {
			decoded[index] = this.codes[base + index] * scale;
		}
		let best = 0;
		let bestScore = -Infinity;
		for (let cell = 0; cell < this.nlist; cell++) {
			const score = this.centroidDot(decoded, cell);
			if (score > bestScore) {
				bestScore = score;
				best = cell;
			}
		}
		return best;
	}

	/** True once the index has grown or shrunk enough since training that the cells no longer fit the data. */
	private drifted(): boolean {
		return this.centroids !== undefined
			&& (this.liveCount > this.trainedRows * 2 || this.liveCount < this.trainedRows * 0.4);
	}

	/**
	 * Spherical k-means on a sample, then assignment of every live row. A generator so a caller can run it in slices
	 * (`warm`) or to completion (`train`). Centroids and cells are installed in one synchronous step at the end, and
	 * rows added while it ran are assigned in that same step.
	 */
	private *trainSteps(): Generator<void, void, void> {
		const dims = this.dims;
		const usedAtStart = this.used;
		const liveSlots: number[] = [];
		for (let slot = 0; slot < usedAtStart; slot++) {
			if (this.alive[slot] === 1) {
				liveSlots.push(slot);
			}
		}
		const rows = liveSlots.length;
		if (rows < 64) {
			this.centroids = undefined;
			this.nlist = 0;
			this.cells = [];
			return;
		}
		const nlist = Math.max(16, Math.min(160, Math.round(Math.sqrt(rows) / 1.5)));
		const random = mulberry32(0x9e3779b9 ^ rows);
		const sampleSize = Math.min(rows, Math.max(nlist * 24, 2_048));
		const sample = new Float32Array(sampleSize * dims);
		const order = liveSlots.slice();
		for (let index = 0; index < sampleSize; index++) {
			// Partial Fisher-Yates for an unbiased sample.
			const pick = index + Math.floor(random() * (rows - index));
			[order[index], order[pick]] = [order[pick], order[index]];
			this.decodeInto(order[index], sample, index * dims);
		}
		let centroids = new Float32Array(nlist * dims);
		for (let cell = 0; cell < nlist; cell++) {
			centroids.set(sample.subarray(cell * dims, (cell + 1) * dims), cell * dims);
		}
		yield;
		const assignment = new Int32Array(sampleSize);
		for (let iteration = 0; iteration < 4; iteration++) {
			for (let index = 0; index < sampleSize; index++) {
				assignment[index] = bestCell(sample, index * dims, centroids, nlist, dims);
				if (index % 8 === 7) {
					yield;
				}
			}
			const next = new Float32Array(nlist * dims);
			const counts = new Int32Array(nlist);
			for (let index = 0; index < sampleSize; index++) {
				const cell = assignment[index];
				counts[cell]++;
				const base = index * dims;
				const offset = cell * dims;
				for (let d = 0; d < dims; d++) {
					next[offset + d] += sample[base + d];
				}
			}
			for (let cell = 0; cell < nlist; cell++) {
				const offset = cell * dims;
				if (counts[cell] === 0) {
					const seed = Math.floor(random() * sampleSize) * dims;
					next.set(sample.subarray(seed, seed + dims), offset);
				}
				let norm = 0;
				for (let d = 0; d < dims; d++) {
					norm += next[offset + d] * next[offset + d];
				}
				norm = Math.sqrt(norm) || 1;
				for (let d = 0; d < dims; d++) {
					next[offset + d] /= norm;
				}
			}
			centroids = next;
			yield;
		}
		// Assign every row that existed when training started. Done against the local centroids, so queries keep
		// using the previous cells (or a flat scan) until the swap below.
		const cellFor = new Int32Array(rows);
		const row = new Float32Array(dims);
		for (let index = 0; index < rows; index++) {
			this.decodeInto(liveSlots[index], row, 0);
			cellFor[index] = bestCell(row, 0, centroids, nlist, dims);
			if (index % 8 === 7) {
				yield;
			}
		}
		// Install, synchronously.
		const cells: number[][] = Array.from({ length: nlist }, () => []);
		for (let index = 0; index < rows; index++) {
			const slot = liveSlots[index];
			if (this.alive[slot] === 1) {
				cells[cellFor[index]].push(slot);
				this.cellOf[slot] = cellFor[index];
			}
		}
		this.centroids = centroids;
		this.nlist = nlist;
		this.cells = cells;
		this.trainedRows = rows;
		for (let slot = usedAtStart; slot < this.used; slot++) {
			if (this.alive[slot] === 1) {
				const cell = this.nearestCell(slot);
				this.cellOf[slot] = cell;
				cells[cell].push(slot);
			}
		}
	}

	private decodeInto(slot: number, target: Float32Array, offset: number): void {
		const scale = this.scales[slot];
		const base = slot * this.dims;
		let norm = 0;
		for (let index = 0; index < this.dims; index++) {
			const value = this.codes[base + index] * scale;
			target[offset + index] = value;
			norm += value * value;
		}
		norm = Math.sqrt(norm) || 1;
		for (let index = 0; index < this.dims; index++) {
			target[offset + index] /= norm;
		}
	}
}

/** Bounded top-k by score without sorting everything. */
class TopK {
	private readonly slots: number[] = [];
	private readonly scores: number[] = [];
	private minIndex = -1;
	private readonly size: number;
	constructor(size: number) {
		this.size = size;
	}

	push(slot: number, score: number): void {
		if (this.slots.length < this.size) {
			this.slots.push(slot);
			this.scores.push(score);
			this.minIndex = -1;
			return;
		}
		if (this.minIndex < 0) {
			this.minIndex = this.findMin();
		}
		if (score <= this.scores[this.minIndex]) {
			return;
		}
		this.slots[this.minIndex] = slot;
		this.scores[this.minIndex] = score;
		this.minIndex = this.findMin();
	}

	sorted(): Array<{ slot: number; score: number }> {
		return this.slots
			.map((slot, index) => ({ slot, score: this.scores[index] }))
			.sort((left, right) => right.score - left.score);
	}

	private findMin(): number {
		let min = 0;
		for (let index = 1; index < this.scores.length; index++) {
			if (this.scores[index] < this.scores[min]) {
				min = index;
			}
		}
		return min;
	}
}

function bestCell(source: Float32Array, offset: number, centroids: Float32Array, nlist: number, dims: number): number {
	let best = 0;
	let bestScore = -Infinity;
	for (let cell = 0; cell < nlist; cell++) {
		const base = cell * dims;
		let sum = 0;
		for (let d = 0; d < dims; d++) {
			sum += source[offset + d] * centroids[base + d];
		}
		if (sum > bestScore) {
			bestScore = sum;
			best = cell;
		}
	}
	return best;
}

function copyInto<T extends Float32Array | Int32Array | Uint8Array>(target: T, source: T, count: number): T {
	target.set(source.subarray(0, count));
	return target;
}

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
