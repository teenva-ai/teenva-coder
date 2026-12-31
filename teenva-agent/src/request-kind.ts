/**
 * Broad analysis requests. Ordinary coding and a short question are not broad.
 * Misspellings of the usual words still count.
 */

const BROAD = /\b(?:analy[sz]e|analysis|anlysis|analysys|analize|analise|overview|overveiw|architecture|architecure|architechture|investigate|investigation|audit|survey|explore the (?:project|codebase|repo|repository)|how (?:does|do) (?:this|the) (?:project|codebase|system|app) work|report on|write a report|full review)\b/i;

const CODING = /\b(?:fix|implement|add|change|edit|rename|refactor|bug|error|failing test)\b/i;

export function isBroadAnalysis(message: string | undefined): boolean {
	const text = (message ?? '').trim();
	if (text.length < 12) {
		return false;
	}
	if (!BROAD.test(text)) {
		return false;
	}
	// A coding request that only mentions analysis in passing stays ordinary.
	if (CODING.test(text) && !/\b(?:analy[sz]e|analysis|report|overview|architecture|investigate|audit)\b/i.test(text)) {
		return false;
	}
	return true;
}

export const BROAD_ANALYSIS_STEPS = 15;

export const BROAD_ANALYSIS_NUDGE = 'You have spent many steps on this analysis. Finish now with the findings you have, the paths, and what you did not check.';

/** Ask once, only for a broad analysis that is still calling tools. Autopilot and ordinary coding are left alone. */
export function broadAnalysisNudge(input: { message: string; steps: number; alreadyAsked: boolean; autopilot: boolean; callingTools: boolean }): string | undefined {
	if (input.alreadyAsked || input.autopilot || !input.callingTools || input.steps < BROAD_ANALYSIS_STEPS) {
		return undefined;
	}
	return isBroadAnalysis(input.message) ? BROAD_ANALYSIS_NUDGE : undefined;
}
