/**
 * Central, owner-gated AI pricing.
 *
 * The chargeable credit price for an AI tool is **not** hard-coded in the tool
 * catalogue. It is resolved here from an owner-supplied JSON table
 * (`AI_CREDIT_PRICES`). This keeps pricing centrally configurable and subject to
 * owner approval: until the owner sets a price for a tool, that tool has no
 * approved price and `/ai/run` fails closed rather than generating unpaid.
 *
 * Parsing rules (fail closed):
 *   * unset / empty / non-JSON / non-object  -> no approved prices;
 *   * unknown tool slugs are ignored;
 *   * a price must be a positive safe integer (whole credits) and is capped so a
 *     typo cannot set an absurd price;
 *   * if nothing valid remains, the table is empty (fail closed).
 *
 * The resolved table is immutable so a caller cannot mutate approved prices.
 */

import { AI_TOOL_SLUGS } from '@quickbiz/shared';
import type { Bindings } from '../config/env';

/** Upper bound for a single tool price, to catch typos (1,000,000 credits). */
export const MAX_TOOL_PRICE = 1_000_000;

export interface AiPricing {
  /** Approved slug -> credit cost. Frozen; empty when nothing is approved. */
  readonly prices: Readonly<Record<string, number>>;
  /** Approved credit cost for a tool, or null when no price is approved. */
  priceOf(slug: string): number | null;
  /** True only when an approved price exists for the tool. */
  isApproved(slug: string): boolean;
}

const EMPTY_PRICING: AiPricing = Object.freeze({
  prices: Object.freeze({}) as Readonly<Record<string, number>>,
  priceOf: () => null,
  isApproved: () => false,
});

const AI_TOOL_SLUG_SET: ReadonlySet<string> = new Set(AI_TOOL_SLUGS);

/**
 * Resolve the approved pricing table from the environment.
 *
 * Never throws: a malformed value degrades to "no approved prices" so a bad env
 * var cannot start charging or crash the request path.
 */
export function resolveAiPricing(bindings: Bindings): AiPricing {
  const raw = bindings.AI_CREDIT_PRICES?.trim();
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
  for (const [slug, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!AI_TOOL_SLUG_SET.has(slug)) continue; // ignore unknown slugs
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) continue;
    if (value <= 0 || value > MAX_TOOL_PRICE) continue;
    prices[slug] = value;
  }

  if (Object.keys(prices).length === 0) return EMPTY_PRICING;

  const frozen = Object.freeze(prices) as Readonly<Record<string, number>>;
  return Object.freeze({
    prices: frozen,
    priceOf: (slug: string) => frozen[slug] ?? null,
    isApproved: (slug: string) => typeof frozen[slug] === 'number',
  });
}
