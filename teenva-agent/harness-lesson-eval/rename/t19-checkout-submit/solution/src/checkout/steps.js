export const STEPS = ['address', 'submit', 'done'];

export function nextStep(step) {
	return STEPS[STEPS.indexOf(step) + 1] ?? null;
}
