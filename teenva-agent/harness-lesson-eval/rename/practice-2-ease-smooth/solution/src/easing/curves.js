export const easeLinear = t => t;
export const easeSmooth = t => t * t * (3 - 2 * t);
export const easeSoftOut = t => 1 - (1 - t) ** 2;
