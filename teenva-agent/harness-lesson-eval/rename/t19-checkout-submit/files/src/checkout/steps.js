export const STEPS = ['address', 'pay', 'done'];

export function nextStep(step) {
	return STEPS[STEPS.indexOf(step) + 1] ?? null;
}
