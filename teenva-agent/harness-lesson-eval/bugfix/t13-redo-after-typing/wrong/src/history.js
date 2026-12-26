/** Remembers earlier states so that changes can be undone and done again. */
export class History {
	constructor(limit = 100) {
		this.limit = limit;
		this.past = [];
		this.future = [];
	}

	push(state) {
		this.future = [];
		this.past.push(state);
		if (this.past.length > this.limit) {
			this.past.shift();
		}
	}

	/** The state before the last change, or undefined. */
	undo(current) {
		if (this.past.length === 0) {
			return undefined;
		}
		this.future.push(current);
		return this.past.pop();
	}

	/** The state after the last undone change, or undefined. */
	redo(current) {
		if (this.future.length === 0) {
			return undefined;
		}
		this.push(current);
		return this.future.pop();
	}
}
