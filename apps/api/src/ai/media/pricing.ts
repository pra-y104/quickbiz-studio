/**
 * Central, owner-gated AI media pricing.
 *
 * The chargeable credit price for image/video generation is **not** hard-coded.
 * It is resolved from an owner-supplied JSON table (`AI_MEDIA_CREDIT_PRICES`)
 * keyed by media kind (`image` / `video`). Until the owner sets a price for a
 * kind, that kind has no approved price and media generation fails closed rather
 * than generating unpaid. This mirrors the text pricing table exactly.
 *
 * Parsing rules (fail closed):
 *   * unset / empty / non-JSON / non-object  -> no approved prices;
 *   * unknown kinds are ignored;
 *   * a price must be a positive safe integer and is capped so a typo cannot set
 *     an absurd price;
 *   * if nothing valid remains, the table is empty (fail closed).
 */

import { AI_MEDIA_KINDS, type AiMediaKind } from './provider';
import type { Bindings } from '../../config/env';

/** Upper bound for a single kind price, to catch typos (1,000,000 credits). */
export const MAX_MEDIA_PRICE = 1_000_000;

export interface AiMediaPricing {
  /** Approved kind -> credit cost. Frozen; empty when nothing is approved. */
  readonly prices: Readonly<Record<string, number>>;
  /** Approved credit cost for a kind, or null when no price is approved. */
  priceOf(kind: AiMediaKind): number | null;
  /** True only when an approved price exists for the kind. */
  isApproved(kind: AiMediaKind): boolean;
}

const EMPTY_PRICING: AiMediaPricing = Object.freeze({
  prices: Object.freeze({}) as Readonly<Record<string, number>>,
  priceOf: () => null,
  isApproved: () => false,
});

const MEDIA_KIND_SET: ReadonlySet<string> = new Set(AI_MEDIA_KINDS);

/**
 * Resolve the approved media pricing table from the environment.
 *
 * Never throws: a malformed value degrades to "no approved prices" so a bad env
 * var cannot start charging or crash the request path.
 */
export function resolveMediaPricing(bindings: Bindings): AiMediaPricing {
  const raw = bindings.AI_MEDIA_CREDIT_PRICES?.trim();
  if (!raw) return EMPTY_PRICING;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_PRICING;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return EMPTY_PRICING;
  }

  const prices: Record<string, number> = {};
  for (const [kind, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!MEDIA_KIND_SET.has(kind)) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) continue;
    if (value <= 0 || value > MAX_MEDIA_PRICE) continue;
    prices[kind] = value;
  }

  if (Object.keys(prices).length === 0) return EMPTY_PRICING;

  const frozen = Object.freeze(prices) as Readonly<Record<string, number>>;
  return Object.freeze({
    prices: frozen,
    priceOf: (kind: AiMediaKind) => frozen[kind] ?? null,
    isApproved: (kind: AiMediaKind) => typeof frozen[kind] === 'number',
  });
}
