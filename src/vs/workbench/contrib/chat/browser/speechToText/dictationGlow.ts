/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Shared dictation-mic glow helpers: the audio-intensity reducer and the
 * theme-tuned rim accent. The DOM applier that consumes these lives in
 * `dictationGlowController.ts`; callers own their own animation loop, target
 * and gating.
 *
 * This module is intentionally pure (no DOM / CSS imports) so it stays unit
 * testable.
 */

import { Color, HSLA } from '../../../../../base/common/color.js';

/**
 * Reduce an analyser's frequency data to a normalized [0, 1] intensity. Returns
 * a small resting value when no analyser is available (before capture).
 * `dataArray` is a ref-cell reused across frames, lazily sized to the bin count.
 */
export function readDictationGlowIntensity(analyser: AnalyserNode | null, dataArray: { value: Uint8Array | undefined }): number {
	if (!analyser) {
		return 0.3;
	}
	if (!dataArray.value || dataArray.value.length !== analyser.frequencyBinCount) {
		dataArray.value = new Uint8Array(analyser.frequencyBinCount);
	}
	analyser.getByteFrequencyData(dataArray.value as Uint8Array<ArrayBuffer>);
	let sum = 0;
	for (let i = 0; i < dataArray.value.length; i++) {
		sum += dataArray.value[i];
	}
	return Math.min(1, (sum / dataArray.value.length) / 80);
}

// --- The rim accent ----------------------------------------------------------

/** Which of the two talking states a rim is showing. */
export type DictationRimMood = 'cool' | 'warm';

/** Whether the surrounding surface is light or dark. */
export type GlowThemeKind = 'light' | 'dark';

/** Saturation (%) bounds for an active rim. */
const RIM_SAT_MIN = 70;
const RIM_SAT_MAX = 96;

/** The historical hardcoded accent, used when no theme color resolves. */
const DICTATION_GLOW_FALLBACK_BACKGROUND = Color.fromHex('#3C3C3C');

/**
 * The rim's lightness, per theme and mood. The warm rim needs a little
 * more lightness than the cool one to read at the same weight, since a
 * blue-violet edge sits darker than a cyan one at equal lightness.
 */
const RIM_LIGHTNESS = {
	dark: { cool: 56, warm: 72 },
	light: { cool: 72, warm: 72 },
} as const;

/**
 * The rim reads a touch off the raw accent: a hair of teal on the cool side keeps
 * listening from looking like a plain blue focus ring, and a hair of magenta on
 * the warm side widens the contrast between talking states.
 */
const RIM_HUE_SHIFT = { cool: -10, warm: 7 } as const;

/**
 * Tune a raw accent into the color a rim actually paints with: hue nudged off the
 * accent, saturation bounded so a washed-out or neon theme color still reads as
 * light, and lightness pinned so the rim carries the same weight in any theme.
 */
export function resolveDictationRimAccent(accent: Color, mood: DictationRimMood, theme: GlowThemeKind, background?: Color): IDictationRimAccent {
	const { h, s } = accent.hsla;
	const tuned = new Color(new HSLA(
		(h + RIM_HUE_SHIFT[mood] + 360) % 360,
		Math.min(RIM_SAT_MAX, Math.max(RIM_SAT_MIN, s * 100)) / 100,
		RIM_LIGHTNESS[theme][mood] / 100,
		1,
	));
	const contrasted = (background ?? (theme === 'light' ? Color.white : DICTATION_GLOW_FALLBACK_BACKGROUND)).ensureConstrast(tuned, 3);
	return {
		hue: contrasted.hsla.h,
		saturation: Math.round(contrasted.hsla.s * 100),
		lightness: Math.round(contrasted.hsla.l * 100),
	};
}

/** The HSL parts a rim paints with, as resolved by {@link resolveDictationRimAccent}. */
export interface IDictationRimAccent {
	readonly hue: number;
	readonly saturation: number;
	readonly lightness: number;
}
