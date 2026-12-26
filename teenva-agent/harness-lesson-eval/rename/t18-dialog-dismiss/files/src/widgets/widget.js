export class Widget {
	constructor(options = {}) {
		this.options = options;
		this.open = true;
	}

	notify(name, value) {
		return this.options[name]?.(value);
	}
}
