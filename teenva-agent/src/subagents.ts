import type { EditSubagentResult } from './edit-subagent.ts';
import type { Message, RunResult } from './types.ts';

/** explore reads only. review, security and ui-consistency search and read files, then submit_review. edit works in its own worktree checkout. */
export type SubagentProfile = 'explore' | 'review' | 'security' | 'ui-consistency' | 'edit';

export interface PendingChild {
	record: SubagentRecord;
	prompt: string;
	modelId?: string;
	resume?: Message[];
}

export interface SubagentRecord {
	id: string;
	profile: SubagentProfile;
	messages: Message[];
	aborted: boolean;
	running: boolean;
	done?: Promise<RunResult>;
	/** Edit subagents only: the patch waiting for apply_task_patch. */
	edit?: EditSubagentResult;
}

export class SubagentRegistry {
	private records = new Map<string, SubagentRecord>();
	private next = 1;

	create(profile: SubagentProfile): SubagentRecord {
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
