export class Timestamps {
	name = 'timestamps';

	constructor(now) {
		this.now = now;
	}

	beforeSave(note) {
		return { ...note, savedAt: this.now() };
	}
}
