/**
 * The rules ledger (K4b): which rule ids the model has been shown this session, through which channel, and which files
 * it changed. Nothing is shown twice, and the finish checklist can say which rules the model never saw.
 *
 * It serialises to plain JSON so the host can keep it with the session state (`.teenva/sessions/<id>.knowledge.json`).
 */

export type ShownVia = 'digest' | 'attach' | 'turn' | 'tool';

export interface LedgerCounters {
	/** Finish checklists put in front of the model. */
	checklistShown: number;
	/** Detector findings reported in tool results. */
	detectorFindings: number;
	/** Glob attaches appended to tool results. */
	attaches: number;
	/** Per-turn blocks injected. */
	turnBlocks: number;
}

export interface LedgerSnapshot {
	version: 1;
	shown: Record<string, { via: ShownVia; turn: number }>;
	changed: string[];
	counters: LedgerCounters;
}

const MAX_CHANGED = 500;

export class RulesLedger {
	private readonly shownRules = new Map<string, { via: ShownVia; turn: number }>();
	private readonly changed = new Set<string>();
	private turn = 0;
	readonly counters: LedgerCounters = { checklistShown: 0, detectorFindings: 0, attaches: 0, turnBlocks: 0 };

	/** The host calls this once per user turn so the ledger can tell when a rule was shown. */
	nextTurn(): number {
		return ++this.turn;
	}

	currentTurn(): number {
		return this.turn;
	}

	recordShown(ids: Iterable<string>, via: ShownVia): void {
		for (const id of ids) {
			if (id && !this.shownRules.has(id)) {
				this.shownRules.set(id, { via, turn: this.turn });
			}
		}
	}

	shown(id: string): boolean {
		return this.shownRules.has(id);
	}

	shownVia(id: string): ShownVia | undefined {
		return this.shownRules.get(id)?.via;
	}

	/** A copy for `excludeIds` and `forFile({exclude})`. */
	shownSet(): ReadonlySet<string> {
		return new Set(this.shownRules.keys());
	}

	shownIds(): string[] {
		return [...this.shownRules.keys()];
	}

	recordChanged(filePath: string): void {
		if (filePath && (this.changed.has(filePath) || this.changed.size < MAX_CHANGED)) {
			this.changed.add(filePath);
		}
	}

	changedFiles(): string[] {
		return [...this.changed];
	}

	toJSON(): LedgerSnapshot {
		return { version: 1, shown: Object.fromEntries(this.shownRules), changed: [...this.changed], counters: { ...this.counters } };
	}

	static fromJSON(data: unknown): RulesLedger {
		const ledger = new RulesLedger();
		ledger.restore(data);
		return ledger;
	}

	restore(data: unknown): void {
		if (!data || typeof data !== 'object') {
			return;
		}
		const snapshot = data as Partial<LedgerSnapshot>;
		const vias: readonly string[] = ['digest', 'attach', 'turn', 'tool'];
		for (const [id, entry] of Object.entries(snapshot.shown ?? {})) {
			if (entry && typeof entry === 'object' && vias.includes((entry as { via?: string }).via ?? '')) {
				const { via, turn } = entry as { via: ShownVia; turn?: number };
				this.shownRules.set(id, { via, turn: typeof turn === 'number' ? turn : 0 });
				this.turn = Math.max(this.turn, typeof turn === 'number' ? turn : 0);
			}
		}
		for (const file of Array.isArray(snapshot.changed) ? snapshot.changed : []) {
			if (typeof file === 'string') {
				this.recordChanged(file);
			}
		}
		for (const key of Object.keys(this.counters) as Array<keyof LedgerCounters>) {
			const value = snapshot.counters?.[key];
			if (typeof value === 'number' && value >= 0) {
				this.counters[key] = value;
			}
		}
	}
}
