/** Follow-ups wait here until the next tool boundary. The in-flight tool is not cancelled. */
export class SteerQueue {
	private items: string[] = [];

	enqueue(text: string): void {
		const trimmed = text.trim();
		if (trimmed) {
			this.items.push(trimmed);
		}
	}

	drain(): string | undefined {
		return this.items.shift();
	}

	pending(): string[] {
		return [...this.items];
	}

	move(from: number, to: number): void {
		if (from < 0 || to < 0 || from >= this.items.length || to >= this.items.length || from === to) {
			return;
		}
		const [item] = this.items.splice(from, 1);
		if (item !== undefined) {
			this.items.splice(to, 0, item);
		}
	}
}
