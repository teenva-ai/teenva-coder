import { targetAt } from './thermostat.js';

/** Whether to heat. Within half a degree of the target the heating stays as it is. */
export function shouldHeat(schedule, day, clock, temperature, heating) {
	const target = targetAt(schedule, day, clock);
	if (target === undefined) {
		return false;
	}
	if (temperature < target - 0.5) {
		return true;
	}
	return temperature > target + 0.5 ? false : heating;
}
