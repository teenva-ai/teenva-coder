const SECRET_KEY = /api[_-]?key|secret|token|password/i;

export interface PreparedCloudRun {
	reviewUrl: string;
	env: Record<string, string>;
}

/** Cloud is opt-in. The worker environment keeps no personal secrets, and the run needs a review link. */
export function prepareCloudRun(input: {
	reviewUrl?: string;
	env: Record<string, string | undefined>;
}): { ok: true; run: PreparedCloudRun } | { ok: false; reason: string } {
	const reviewUrl = input.reviewUrl?.trim() ?? '';
	if (reviewUrl.length === 0) {
		return { ok: false, reason: 'A cloud run needs a review link before it starts.' };
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(input.env)) {
		if (value === undefined || SECRET_KEY.test(key)) {
			continue;
		}
		env[key] = value;
	}
	return { ok: true, run: { reviewUrl, env } };
}
