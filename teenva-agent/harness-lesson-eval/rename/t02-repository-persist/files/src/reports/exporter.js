export class ReportExporter {
	constructor() {
		this.saved = {};
	}

	save(name, rows) {
		this.saved[name] = rows.map(row => Object.values(row).join(',')).join('\n');
		return name;
	}
}
