import { checkIndex, moveItem } from './list.js';

export class Playlist {
	#songs;
	#current = 0;

	constructor(songs) {
		this.#songs = [...songs];
	}

	get songs() {
		return [...this.#songs];
	}

	/** The song that is playing. Changing the list never changes the song. */
	get playing() {
		return this.#songs[this.#current];
	}

	play(index) {
		checkIndex(this.#songs, index);
		this.#current = index;
	}

	next() {
		this.#current = (this.#current + 1) % this.#songs.length;
	}

	insert(index, song) {
		this.#songs.splice(index, 0, song);
		if (index <= this.#current) {
			this.#current += 1;
		}
	}

	move(from, to) {
		checkIndex(this.#songs, from);
		checkIndex(this.#songs, to);
		const order = moveItem([...this.#songs.keys()], from, to);
		this.#songs = moveItem(this.#songs, from, to);
		this.#current = order.indexOf(this.#current);
	}
}
