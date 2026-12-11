import type { Message, RunResult } from './types.ts';

export interface PendingChild {
	record: SubagentRecord;
	prompt: string;
	modelId?: string;
	resume?: Message[];
}

export interface SubagentRecord {
	id: string;
	profile: 'explore' | 'review';
	messages: Message[];
	aborted: boolean;
	running: boolean;
	done?: Promise<RunResult>;
}

export class SubagentRegistry {
	private records = new Map<string, SubagentRecord>();
	private next = 1;

	create(profile: 'explore' | 'review'): SubagentRecord {
		const record: SubagentRecord = {
			id: `sub-${this.next}`,
			profile,
			messages: [],
			aborted: false,
			running: false,
		};
		this.next += 1;
		this.records.set(record.id, record);
		return record;
	}

	get(id: string): SubagentRecord | undefined {
		return this.records.get(id);
	}

	interrupt(id: string): boolean {
		const record = this.records.get(id);
		if (!record) {
			return false;
		}
		record.aborted = true;
		return true;
	}
}
