import { describe, expect, it } from 'vitest';
import { resolveAiPricing, MAX_TOOL_PRICE } from '../ai/pricing';
import { testEnv } from './test-env';

describe('resolveAiPricing (owner-gated central pricing)', () => {
  it('has no approved prices when unset or empty', () => {
    expect(resolveAiPricing(testEnv()).isApproved('ai-writer')).toBe(false);
    expect(resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '' })).priceOf('ai-writer')).toBeNull();
    expect(resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '   ' })).priceOf('ai-writer')).toBeNull();
  });

  it('fails closed on malformed JSON or a non-object', () => {
    expect(
      resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '{not json' })).isApproved('ai-writer'),
    ).toBe(false);
    expect(resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '[1,2,3]' })).isApproved('ai-writer')).toBe(
      false,
    );
    expect(resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '42' })).isApproved('ai-writer')).toBe(
      false,
    );
  });

  it('approves valid positive integer prices per tool', () => {
    const pricing = resolveAiPricing(
      testEnv({ AI_CREDIT_PRICES: '{"ai-writer":2,"translator":1}' }),
    );

    expect(pricing.priceOf('ai-writer')).toBe(2);
    expect(pricing.priceOf('translator')).toBe(1);
    expect(pricing.isApproved('ai-writer')).toBe(true);
    // A tool with no approved price stays unpriced.
    expect(pricing.priceOf('text-improver')).toBeNull();
    expect(pricing.isApproved('text-improver')).toBe(false);
  });

  it('ignores unknown slugs and invalid prices', () => {
    const pricing = resolveAiPricing(
      testEnv({
        AI_CREDIT_PRICES:
          '{"ai-writer":2,"not-a-tool":5,"translator":0,"text-improver":-1,"social-caption":1.5}',
      }),
    );

    expect(pricing.priceOf('ai-writer')).toBe(2);
    expect(pricing.priceOf('not-a-tool')).toBeNull();
    expect(pricing.priceOf('translator')).toBeNull();
    expect(pricing.priceOf('text-improver')).toBeNull();
    expect(pricing.priceOf('social-caption')).toBeNull();
  });

  it('rejects an absurd price above the cap', () => {
    const pricing = resolveAiPricing(
      testEnv({ AI_CREDIT_PRICES: `{"ai-writer":${MAX_TOOL_PRICE + 1}}` }),
    );
    expect(pricing.isApproved('ai-writer')).toBe(false);
  });

  it('returns an immutable table', () => {
    const pricing = resolveAiPricing(testEnv({ AI_CREDIT_PRICES: '{"ai-writer":2}' }));
    expect(Object.isFrozen(pricing.prices)).toBe(true);
  });
});
