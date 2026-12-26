export class Draft {
	constructor(text = '') {
		this.text = text;
		this.versions = [];
	}

	save() {
		this.versions.push(this.text);
		return this.versions.length;
	}

	clear() {
		this.text = '';
		return 0;
	}
}
