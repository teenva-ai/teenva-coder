import { STEPS } from './steps.js';

export function progress(t, current) {
	return STEPS.map(step => (step === current ? `[${t(`checkout.${step}`)}]` : t(`checkout.${step}`))).join(' > ');
}
