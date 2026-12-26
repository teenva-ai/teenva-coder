export class Timestamps {
	name = 'timestamps';

	constructor(now) {
		this.now = now;
	}

	beforeWrite(note) {
		return { ...note, savedAt: this.now() };
	}
}
