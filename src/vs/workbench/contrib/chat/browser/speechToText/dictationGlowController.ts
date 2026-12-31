/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/dictationGlow.css';
import { $ } from '../../../../../base/browser/dom.js';
import { Color } from '../../../../../base/common/color.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DictationRimMood, GlowThemeKind, resolveDictationRimAccent } from './dictationGlow.js';

export type { GlowThemeKind };

/**
 * The DOM applier for the dictation microphone rim light.
 *
 * The rim design is inspired by the work of Jakub Antalik (@Jakubantalik).
 */

/** Base strength of an active rim, before the audio level is applied. */
const ACTIVE_RIM_STRENGTH = 1.02;

/** Per-theme opacity of the three rim layers (ring / inner wash / bloom). */
const RIM_LAYER_OPACITY = {
	dark: { ring: 1, inner: 0.44, bloom: 0.66 },
	light: { ring: 1, inner: 0.3, bloom: 0.8 },
} as const;

/** Seconds for one full breath cycle. */
const RIM_DURATION = 2.3;

/**
 * Which of the two talking states the rim is showing. Published as a class so
 * high-contrast themes can style each one.
 */
type RimMood = DictationRimMood;

/** A live layer mounted on the inline slot. */
interface IMountedLayer extends IDisposable {
	readonly host: HTMLElement;
	/** Advance motion + intensity from the smoothed audio `level` ([0,1]). */
	drive(level: number): void;
	/** Pin to a representative still frame (reduced motion). */
	driveStatic(level: number): void;
}

/**
 * A single sinusoidal oscillator ping-ponging a CSS custom property between `from`
 * and `to`. Desynced periods are what keep the rim from reading as a mechanical
 * pulse: no two regions swell at the same time.
 */
interface IOscillator {
	readonly prop: string;
	readonly from: number;
	readonly to: number;
	/** Full period, in seconds. */
	readonly period: number;
	/** Phase offset, in seconds. */
	readonly delay: number;
	readonly unit: '' | 'px';
}

/** Breathing parameters, theme-tuned. */
function rimMotionParams(theme: GlowThemeKind, duration: number) {
	const dark = theme === 'dark';
	const scale = duration / RIM_DURATION;
	return {
		/** How much the blobs grow and shrink. */
		spread: 0.28,
		/** How far the blobs drift, in px. */
		drift: dark ? 33 : 40,
		/** Depth of the per-quadrant opacity swell. */
		opacityDepth: dark ? 0.48 : 0.45,
		/** Depth of the global height swell. */
		breathDepth: dark ? 0.34 : 0.22,
		/** Base period for the opacity swell. */
		opacityPeriod: (dark ? 1.9 : 2.6) * scale,
		/** Base period for the size swell. */
		sizePeriod: (dark ? 2.6 : 4.6) * scale,
		/** Period of the global height swell. */
		breathPeriod: (dark ? 2.4 : 5.5) * scale,
	};
}

function rimOscillators(theme: GlowThemeKind, duration: number): IOscillator[] {
	const { spread, drift, opacityDepth, breathDepth, opacityPeriod, sizePeriod, breathPeriod } = rimMotionParams(theme, duration);
	return [
		{ prop: '--vg-w1', from: 1 - spread, to: 1 + spread * 1.1, period: sizePeriod * 0.9, delay: 0, unit: '' },
		{ prop: '--vg-h1', from: 1 + spread * 0.9, to: 1 - spread * 0.85, period: sizePeriod * 1.26, delay: 0, unit: '' },
		{ prop: '--vg-x1', from: -drift, to: drift * 0.9, period: opacityPeriod * 1.6, delay: 0, unit: 'px' },
		{ prop: '--vg-y1', from: drift * 0.55, to: -drift * 0.7, period: opacityPeriod * 1.6, delay: 0, unit: 'px' },
		{ prop: '--vg-w2', from: 1 + spread, to: 1 - spread * 0.85, period: sizePeriod * 1.1, delay: 0, unit: '' },
		{ prop: '--vg-h2', from: 1 - spread * 0.8, to: 1 + spread * 1.05, period: sizePeriod * 0.81, delay: 0, unit: '' },
		{ prop: '--vg-x2', from: drift * 0.8, to: -drift * 0.9, period: opacityPeriod * 1.88, delay: 0, unit: 'px' },
		{ prop: '--vg-y2', from: -drift, to: drift * 0.65, period: opacityPeriod * 1.88, delay: 0, unit: 'px' },
		{ prop: '--vg-w3', from: 1 - spread * 0.6, to: 1 + spread * 1.15, period: sizePeriod * 0.98, delay: 0, unit: '' },
		{ prop: '--vg-h3', from: 1 + spread * 0.75, to: 1 - spread, period: sizePeriod * 1.4, delay: 0, unit: '' },
		{ prop: '--vg-x3', from: -drift * 0.6, to: drift, period: opacityPeriod * 1.45, delay: 0, unit: 'px' },
		{ prop: '--vg-y3', from: -drift * 0.85, to: drift * 0.45, period: opacityPeriod * 1.45, delay: 0, unit: 'px' },
		{ prop: '--vg-breath', from: 1 - breathDepth, to: 1 + breathDepth, period: breathPeriod, delay: 0, unit: '' },
		{ prop: '--vg-op-tl', from: 1 - opacityDepth, to: 1, period: opacityPeriod, delay: 0, unit: '' },
		{ prop: '--vg-op-tr', from: 1 - opacityDepth, to: 1, period: opacityPeriod * 1.32, delay: opacityPeriod * 0.28, unit: '' },
		{ prop: '--vg-op-bl', from: 1 - opacityDepth, to: 1, period: opacityPeriod * 0.84, delay: opacityPeriod * 0.55, unit: '' },
		{ prop: '--vg-op-br', from: 1 - opacityDepth, to: 1, period: opacityPeriod * 1.58, delay: opacityPeriod * 0.83, unit: '' },
	];
}

function applyOscillators(host: HTMLElement, oscillators: readonly IOscillator[], time: number, animate: boolean): void {
	for (const osc of oscillators) {
		const value = animate
			? osc.from + (osc.to - osc.from) * ((1 - Math.cos(2 * Math.PI * ((time - osc.delay) / osc.period))) / 2)
			: (osc.from + osc.to) / 2;
		host.style.setProperty(osc.prop, osc.unit === 'px' ? `${value.toFixed(2)}px` : value.toFixed(4));
	}
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function nowSeconds(el: HTMLElement): number {
	const view = el.ownerDocument.defaultView;
	return (view?.performance ?? performance).now() / 1000;
}

/**
 * Mount the rim layers (ring, inner wash, bloom and corner catches) on `host` and
 * return a driver for them. `host` already carries the `voice-glow-rim` class.
 */
function mountRimLayers(host: HTMLElement, options: {
	readonly theme: GlowThemeKind;
	readonly mood: RimMood;
	readonly hue: number;
	readonly saturation: number;
	readonly lightness: number;
	readonly strength: number;
	readonly duration: number;
	/** How strongly the audio level modulates the rim. */
	readonly audioGain: number;
	/** Extra, super-linear response so loud peaks bloom rather than just brighten. */
	readonly peakGain: number;
	/** How strongly the audio level speeds the breath up. */
	readonly speedGain: number;
	/** Scales the rim's absolute blob sizes to the host (1 = a chat input box). */
	readonly size?: number;
}): IMountedLayer {
	const store = new DisposableStore();

	const moodClass = `voice-glow-rim-${options.mood}`;
	host.classList.add('voice-glow-rim', moodClass);
	store.add(toDisposable(() => host.classList.remove('voice-glow-rim', moodClass)));

	for (const cls of ['voice-glow-rim-corners', 'voice-glow-rim-bloom']) {
		const el = $('div');
		el.className = cls;
		host.appendChild(el);
		store.add(toDisposable(() => el.remove()));
	}

	const layerOpacity = RIM_LAYER_OPACITY[options.theme];
	host.style.setProperty('--vg-sat', `${options.saturation}%`);
	host.style.setProperty('--vg-light', `${options.lightness}%`);
	host.style.setProperty('--vg-ring-opacity', String(layerOpacity.ring));
	host.style.setProperty('--vg-inner-opacity', String(layerOpacity.inner));
	host.style.setProperty('--vg-bloom-opacity', String(layerOpacity.bloom));
	if (options.size !== undefined) {
		host.style.setProperty('--vg-size', options.size.toFixed(3));
	}

	const oscillators = rimOscillators(options.theme, options.duration);
	let time = 0;
	let previousTimestamp: number | undefined;
	let level = 0.2;

	const apply = (input: number, animate: boolean): void => {
		if (animate) {
			const timestamp = nowSeconds(host);
			const delta = previousTimestamp === undefined ? 0 : Math.min(0.05, timestamp - previousTimestamp);
			previousTimestamp = timestamp;
			const target = clamp01(input);
			// Asymmetric: swell into speech quickly, drift back out of it slowly, so
			// the rim reads as ambient light rather than as a level meter.
			level += (target - level) * (target > level ? 0.3 : 0.08);
			time += delta * (options.speedGain === 0 ? 0.22 : 0.4 + options.speedGain * level);
		} else {
			level = clamp01(input);
		}
		applyOscillators(host, oscillators, time, animate);
		// Peaks read denser than a linear response would give: the extra curve on
		// top of the linear term leaves quiet speech calm but lets a loud moment
		// genuinely bloom, instead of the whole range sitting in a narrow band.
		const peak = level * level;
		host.style.setProperty('--vg-strength', (options.strength * (0.5 + options.audioGain * level + options.peakGain * peak)).toFixed(3));
		// The bloom thickens with the peak too, so "louder" reads as more light
		// rather than only as a brighter hairline.
		host.style.setProperty('--vg-bloom-opacity', (layerOpacity.bloom * (1 + options.peakGain * peak)).toFixed(3));
		// A slow hue wander keeps the light alive without ever leaving the accent.
		const drift = animate ? 14 * Math.sin(time * 0.4) : 0;
		host.style.setProperty('--vg-hue', (options.hue + drift).toFixed(1));
	};

	return {
		host,
		drive: (input: number) => apply(input, true),
		driveStatic: (input: number) => apply(input, false),
		dispose: () => store.dispose(),
	};
}

/** A standalone rim light mounted over a single element. */
export interface IDictationRimLight extends IDisposable {
	/** Advance the rim from the smoothed audio `level` ([0,1]). */
	drive(level: number): void;
	/** Pin to a representative still frame (reduced motion). */
	driveStatic(level: number): void;
	/** Re-mount with a freshly resolved accent / theme. */
	refresh(accent: Color, theme: GlowThemeKind, background?: Color): void;
}

/**
 * The height (px) the rim's blob sizes are authored against — a chat input box.
 * Smaller hosts scale their blobs down from this, so a mic button gets the same
 * light rather than one blob covering the whole element.
 */
const RIM_REFERENCE_HEIGHT = 78;

/**
 * How much of the rim's scale is fixed rather than proportional to the host.
 *
 * Scaling the blobs strictly with the host collapses the effect on a control:
 * the blobs stop overlapping, so the wash breaks into scattered dots and only
 * the hairline survives. Holding part of the scale back keeps them large enough
 * to bleed into one another, which is what makes the rim read as light.
 */
const RIM_SIZE_FLOOR = 0.35;

/**
 * Mount the rim over `target` as an always-on light, for hosts that light a
 * single element — the dictation microphone, which is either open or closed.
 *
 * The rim lives in its own absolutely-positioned slot, so hosts that rebuild
 * their button contents don't tear it out.
 */
export function createDictationRimLight(target: HTMLElement, accent: Color, theme: GlowThemeKind, mood: DictationRimMood = 'cool', background?: Color): IDictationRimLight {
	const store = new DisposableStore();

	if (!target.style.position) {
		target.style.position = 'relative';
	}
	const slot = $('.voice-glow-slot.voice-glow-slot-inline');
	target.appendChild(slot);
	store.add(toDisposable(() => slot.remove()));

	const mount = store.add(new MutableDisposable<IMountedLayer>());
	let level = 0.3;

	const remount = (nextAccent: Color, nextTheme: GlowThemeKind, nextBackground?: Color) => {
		const rim = resolveDictationRimAccent(nextAccent, mood, nextTheme, nextBackground);
		// Measured lazily: hosts commonly build the button before it is attached,
		// and a detached element has no box to measure.
		const height = target.getBoundingClientRect().height;
		const proportion = height > 0 ? Math.min(1, height / RIM_REFERENCE_HEIGHT) : 0;
		mount.clear();
		mount.value = mountRimLayers(slot, {
			theme: nextTheme,
			mood,
			hue: rim.hue,
			saturation: rim.saturation,
			lightness: rim.lightness,
			strength: ACTIVE_RIM_STRENGTH,
			duration: RIM_DURATION,
			audioGain: 0.8,
			peakGain: 0.95,
			speedGain: 0.9,
			size: RIM_SIZE_FLOOR + (1 - RIM_SIZE_FLOOR) * proportion,
		});
		mount.value.driveStatic(level);
	};
	remount(accent, theme, background);

	return {
		drive: (input: number) => {
			level = input;
			mount.value?.drive(input);
		},
		driveStatic: (input: number) => {
			level = input;
			mount.value?.driveStatic(input);
		},
		refresh: remount,
		dispose: () => store.dispose(),
	};
}
