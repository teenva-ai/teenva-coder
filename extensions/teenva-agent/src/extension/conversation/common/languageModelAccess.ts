/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { isKimiK3PlusFamily } from '../../../platform/endpoint/common/chatModelCapabilities';
import * as l10n from '@vscode/l10n';
import type { LanguageModelConfigurationSchema } from 'vscode';

/**
 * Picks a sensible default reasoning-effort level given the levels advertised
 * by an endpoint and the model `family`. The picker must never receive
 * `undefined`, otherwise the UI shows an "undefined" state.
 *
 * Selection order:
 *  - claude-opus-5.5 / claude-haiku-5.5 → 'medium' if available (Anthropic's default for these models)
 *  - other claude / Kimi K3 and newer families → 'high' if available
 *  - other families   → 'medium' if available
 *  - fallback         → the first advertised level
 */
export function pickDefaultReasoningEffort(effortLevels: readonly string[], family: string): string | undefined {
	if (effortLevels.length === 0) {
		return undefined;
	}
	const lowerFamily = family.toLowerCase();
	const defaultsToMedium = /^claude-(?:opus|haiku)-5[.-]5(?![.\d])/.test(lowerFamily);
	const preferred = !defaultsToMedium && (lowerFamily.startsWith('claude') || isKimiK3PlusFamily(lowerFamily)) ? 'high' : 'medium';
	if (effortLevels.includes(preferred)) {
		return preferred;
	}
	return effortLevels[0];
}

/**
 * Returns the localized description shown in the picker hover for a given
 * reasoning-effort `level`. Centralised here so every provider surfaces the
 * same wording. Falls back to the raw level for unknown values.
 */
export function getReasoningEffortDescription(level: string): string {
	switch (level) {
		case 'none': return l10n.t('No reasoning applied');
		case 'minimal': return l10n.t('Minimal reasoning for fastest responses');
		case 'low': return l10n.t('Faster responses with less reasoning');
		case 'medium': return l10n.t('Balanced reasoning and speed');
		case 'high': return l10n.t('Greater reasoning depth but slower');
		case 'xhigh': return l10n.t('Highest reasoning depth but slowest');
		case 'max': return l10n.t('Absolute maximum capability with no constraints');
		default: return level;
	}
}

/**
 * Returns the localized, title-cased picker label for a given
 * reasoning-effort `level`. Centralised here so every provider surfaces the
 * same wording. Falls back to capitalizing an unknown value.
 */
export function getReasoningEffortLabel(level: string): string {
	switch (level) {
		case 'none': return l10n.t('None');
		case 'minimal': return l10n.t('Minimal');
		case 'low': return l10n.t('Low');
		case 'medium': return l10n.t('Medium');
		case 'high': return l10n.t('High');
		case 'xhigh': return l10n.t('Extra High');
		case 'max': return l10n.t('Max');
		default: return level.charAt(0).toUpperCase() + level.slice(1);
	}
}

/**
 * Builds the `reasoningEffort` property descriptor for a model's
 * {@link LanguageModelConfigurationSchema}. Centralises the default-selection
 * and localized descriptions so the picker stays consistent across the
 * Copilot and BYOK code paths.
 */
export function buildReasoningEffortSchemaProperty(effortLevels: readonly string[], family: string): NonNullable<LanguageModelConfigurationSchema['properties']>[string] {
	return {
		type: 'string',
		title: l10n.t('Effort Level'),
		enum: effortLevels,
		enumItemLabels: effortLevels.map(getReasoningEffortLabel),
		enumDescriptions: effortLevels.map(getReasoningEffortDescription),
		default: pickDefaultReasoningEffort(effortLevels, family),
		group: 'navigation',
	};
}

const TOKENS_PER_MILLION = 1_000_000;
const NANO_AIU_DIVISOR = 1_000_000_000;

/**
 * A single pricing tier as returned by CAPI. `cache_read_price` and
 * `max_prompt_tokens` are the current field names; `cache_price` and
 * `context_max` are the earlier spellings and are still accepted.
 */
interface IRawTokenPriceTier {
	input_price?: number;
	cache_read_price?: number;
	cache_price?: number;
	cache_write_price?: number;
	output_price?: number;
	max_prompt_tokens?: number;
	context_max?: number;
}

/**
 * Raw token prices from the CAPI billing response. Supports both the tiered
 * format (API 2026-06-01+, prices in AIUs) and the legacy flat format
 * (pre-2026-06-01, prices in nano-AIUs) which is still used by some endpoints
 * such as the cloud agents (`/agents/swe/models`) model picker.
 */
export interface IRawTokenPrices {
	batch_size?: number;
	input_price?: number;
	cache_price?: number;
	output_price?: number;
	default?: IRawTokenPriceTier;
	long_context?: IRawTokenPriceTier;
}

export interface INormalizedPriceTier {
	readonly inputPrice: number;
	readonly outputPrice: number;
	readonly cachePrice: number | undefined;
	readonly cacheWritePrice: number | undefined;
	readonly contextMax?: number;
}

export interface INormalizedTokenPricing {
	readonly default: INormalizedPriceTier;
	readonly longContext?: INormalizedPriceTier;
}

/**
 * Converts raw billing token prices into normalized AICs (credits) per million tokens.
 * Handles both tiered (AIU) and legacy flat (nano-AIU) formats.
 *
 * When a `long_context` tier is present but its prices match the `default` tier,
 * it is omitted from the result.
 */
export function normalizeTokenPrices(tokenPrices: IRawTokenPrices | undefined): INormalizedTokenPricing | undefined {
	if (!tokenPrices) {
		return undefined;
	}
	const batchSize = tokenPrices.batch_size ?? TOKENS_PER_MILLION;
	const scale = TOKENS_PER_MILLION / batchSize;
	const defaultTier = tokenPrices.default;

	if (defaultTier && defaultTier.input_price !== undefined && defaultTier.output_price !== undefined) {
		// Tiered format (API 2026-06-01+): values are in AIUs
		const cacheReadPrice = (tier: IRawTokenPriceTier): number | undefined => {
			const raw = tier.cache_read_price ?? tier.cache_price;
			return raw !== undefined ? raw * scale : undefined;
		};
		const normalized: INormalizedPriceTier = {
			inputPrice: defaultTier.input_price * scale,
			outputPrice: defaultTier.output_price * scale,
			cachePrice: cacheReadPrice(defaultTier),
			cacheWritePrice: defaultTier.cache_write_price !== undefined ? defaultTier.cache_write_price * scale : undefined,
			contextMax: defaultTier.max_prompt_tokens ?? defaultTier.context_max,
		};
		let longContext: INormalizedPriceTier | undefined;
		const lc = tokenPrices.long_context;
		if (lc && lc.input_price !== undefined && lc.output_price !== undefined) {
			const lcNormalized: INormalizedPriceTier = {
				inputPrice: lc.input_price * scale,
				outputPrice: lc.output_price * scale,
				cachePrice: cacheReadPrice(lc),
				cacheWritePrice: lc.cache_write_price !== undefined ? lc.cache_write_price * scale : undefined,
				contextMax: lc.max_prompt_tokens ?? lc.context_max,
			};
			// Only include long-context tier when prices differ from default
			if (lcNormalized.inputPrice !== normalized.inputPrice
				|| lcNormalized.outputPrice !== normalized.outputPrice
				|| lcNormalized.cachePrice !== normalized.cachePrice
				|| lcNormalized.cacheWritePrice !== normalized.cacheWritePrice) {
				longContext = lcNormalized;
			}
		}
		return { default: normalized, longContext };
	}

	// Legacy flat format (pre-2026-06-01): values are in nano-AIUs
	if (tokenPrices.input_price === undefined || tokenPrices.output_price === undefined) {
		return undefined;
	}
	return {
		default: {
			inputPrice: (tokenPrices.input_price / NANO_AIU_DIVISOR) * scale,
			outputPrice: (tokenPrices.output_price / NANO_AIU_DIVISOR) * scale,
			cachePrice: tokenPrices.cache_price !== undefined ? (tokenPrices.cache_price / NANO_AIU_DIVISOR) * scale : undefined,
			cacheWritePrice: undefined,
		},
	};
}
