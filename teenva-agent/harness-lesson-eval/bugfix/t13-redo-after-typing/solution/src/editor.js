import { eraseBefore, insert } from './buffer.js';
import { History } from './history.js';

export class Editor {
	#state = { text: '', cursor: 0 };
	#history = new History();

	get text() {
		return this.#state.text;
	}

	moveTo(cursor) {
		this.#state = { ...this.#state, cursor: Math.min(Math.max(cursor, 0), this.text.length) };
	}

	type(text) {
		this.#change(insert(this.#state, text));
	}

	backspace(count = 1) {
		this.#change(eraseBefore(this.#state, count));
	}

	undo() {
		this.#state = this.#history.undo(this.#state) ?? this.#state;
	}

	redo() {
		this.#state = this.#history.redo(this.#state) ?? this.#state;
	}

	#change(next) {
		this.#history.future = [];
		this.#history.push(this.#state);
		this.#state = next;
	}
}
