import { describe, expect, it } from 'vitest';
import { createOpenAICompatibleMediaAdapter } from '../ai/media/adapters/openai-compatible';
import { AiMediaProviderError } from '../ai/media/provider';
import { resolveMediaPricing, MAX_MEDIA_PRICE } from '../ai/media/pricing';
import {
  describeMediaFailure,
  executeMediaGeneration,
  AiMediaExecutionError,
} from '../ai/media/execution';
import type { Bindings } from '../config/env';

function env(overrides: Partial<Bindings>): Bindings {
  return { ENVIRONMENT: 'development', ...overrides } as Bindings;
}

function imageFetch(payload: unknown, _ok = true, status = 200) {
  return async (): Promise<Response> =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
}

describe('OpenAI-compatible media adapter', () => {
  it('is configured only with the switch on and a key', () => {
    const base = { baseUrl: 'https://x.test/v1', defaultModel: 'm', kinds: ['image'] as const };
    expect(
      createOpenAICompatibleMediaAdapter({
        ...base,
        id: 'a',
        label: 'A',
        apiKey: null,
        enabled: true,
      }).isConfigured(),
    ).toBe(false);
    expect(
      createOpenAICompatibleMediaAdapter({
        ...base,
        id: 'a',
        label: 'A',
        apiKey: 'k',
        enabled: false,
      }).isConfigured(),
    ).toBe(false);
    expect(
      createOpenAICompatibleMediaAdapter({
        ...base,
        id: 'a',
        label: 'A',
        apiKey: 'k',
        enabled: true,
      }).isConfigured(),
    ).toBe(true);
  });

  it('refuses to generate when unconfigured', async () => {
    const adapter = createOpenAICompatibleMediaAdapter({
      id: 'a',
      label: 'A',
      apiKey: null,
      enabled: true,
      baseUrl: 'https://x.test/v1',
      defaultModel: 'm',
      kinds: ['image'],
    });
    await expect(adapter.generate({ kind: 'image', prompt: 'x' })).rejects.toBeInstanceOf(
      AiMediaProviderError,
    );
  });

  it('decodes inline base64 image bytes', async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const b64 = Buffer.from(bytes).toString('base64');
    const adapter = createOpenAICompatibleMediaAdapter({
      id: 'img',
      label: 'Img',
      apiKey: 'k',
      enabled: true,
      baseUrl: 'https://x.test/v1',
      defaultModel: 'm',
      kinds: ['image'],
      fetchImpl: imageFetch({ data: [{ b64_json: b64 }] }) as unknown as typeof fetch,
    });
    const result = await adapter.generate({ kind: 'image', prompt: 'x', width: 256, height: 256 });
    expect(result.mimeType).toBe('image/png');
    expect(Array.from(result.bytes)).toEqual([9, 8, 7]);
    expect(result.width).toBe(256);
  });

  it('fails closed on a URL-only response (no inline bytes)', async () => {
    const adapter = createOpenAICompatibleMediaAdapter({
      id: 'img',
      label: 'Img',
      apiKey: 'k',
      enabled: true,
      baseUrl: 'https://x.test/v1',
      defaultModel: 'm',
      kinds: ['image'],
      fetchImpl: imageFetch({ data: [{ url: 'https://x/y.png' }] }) as unknown as typeof fetch,
    });
    await expect(adapter.generate({ kind: 'image', prompt: 'x' })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('maps a 429 to rate-limited with a retry hint', async () => {
    const adapter = createOpenAICompatibleMediaAdapter({
      id: 'img',
      label: 'Img',
      apiKey: 'k',
      enabled: true,
      baseUrl: 'https://x.test/v1',
      defaultModel: 'm',
      kinds: ['image'],
      fetchImpl: imageFetch({}, false, 429) as unknown as typeof fetch,
    });
    await expect(adapter.generate({ kind: 'image', prompt: 'x' })).rejects.toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 30,
    });
  });

  it('reads a binary video response', async () => {
    const bytes = new Uint8Array([5, 6]);
    const adapter = createOpenAICompatibleMediaAdapter({
      id: 'vid',
      label: 'Vid',
      apiKey: 'k',
      enabled: true,
      baseUrl: 'https://x.test/v1',
      defaultModel: 'm',
      kinds: ['video'],
      fetchImpl: (async () =>
        new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'video/webm' },
        })) as unknown as typeof fetch,
    });
    const result = await adapter.generate({ kind: 'video', prompt: 'x', durationSeconds: 3 });
    expect(result.mimeType).toBe('video/webm');
    expect(result.durationSeconds).toBe(3);
    expect(Array.from(result.bytes)).toEqual([5, 6]);
  });
});

describe('resolveMediaPricing', () => {
  it('is empty when unset or malformed (fail closed)', () => {
    expect(resolveMediaPricing(env({})).priceOf('image')).toBeNull();
    expect(
      resolveMediaPricing(env({ AI_MEDIA_CREDIT_PRICES: 'not json' })).priceOf('image'),
    ).toBeNull();
    expect(
      resolveMediaPricing(env({ AI_MEDIA_CREDIT_PRICES: '[1,2]' })).priceOf('image'),
    ).toBeNull();
  });

  it('accepts positive integer prices and ignores unknown kinds', () => {
    const pricing = resolveMediaPricing(
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4,"video":20,"audio":9,"image2":-1}' }),
    );
    expect(pricing.priceOf('image')).toBe(4);
    expect(pricing.priceOf('video')).toBe(20);
    expect(pricing.isApproved('image')).toBe(true);
    expect(pricing.isApproved('video')).toBe(true);
  });

  it('rejects non-positive, non-integer and over-cap prices', () => {
    const pricing = resolveMediaPricing(
      env({
        AI_MEDIA_CREDIT_PRICES: `{"image":0,"video":${MAX_MEDIA_PRICE + 1}}`,
      }),
    );
    expect(pricing.priceOf('image')).toBeNull();
    expect(pricing.priceOf('video')).toBeNull();
  });
});

describe('executeMediaGeneration', () => {
  const provider = (
    over: Partial<Parameters<typeof executeMediaGeneration>[0]['provider']> = {},
  ) => ({
    id: 'p',
    label: 'P',
    defaultModel: 'm',
    kinds: ['image'] as const,
    isConfigured: () => true,
    generate: async () => ({
      kind: 'image' as const,
      providerId: 'p',
      model: 'm',
      bytes: new Uint8Array([1]),
      mimeType: 'image/png',
      width: null,
      height: null,
      durationSeconds: null,
    }),
    ...over,
  });

  it('throws not-configured when the adapter is not configured', async () => {
    await expect(
      executeMediaGeneration({
        provider: provider({ isConfigured: () => false }),
        request: { kind: 'image', prompt: 'x' },
      }),
    ).rejects.toBeInstanceOf(AiMediaExecutionError);
  });

  it('rejects an empty-bytes response as invalid-response', async () => {
    await expect(
      executeMediaGeneration({
        provider: provider({
          generate: async () => ({
            kind: 'image',
            providerId: 'p',
            model: 'm',
            bytes: new Uint8Array([]),
            mimeType: 'image/png',
            width: null,
            height: null,
            durationSeconds: null,
          }),
        }),
        request: { kind: 'image', prompt: 'x' },
      }),
    ).rejects.toMatchObject({ reason: 'invalid-response' });
  });

  it('maps a provider error to a safe execution error', async () => {
    await expect(
      executeMediaGeneration({
        provider: provider({
          generate: async () => {
            throw new AiMediaProviderError('upstream', 'secret detail');
          },
        }),
        request: { kind: 'image', prompt: 'x' },
      }),
    ).rejects.toMatchObject({ reason: 'upstream' });
  });
});

describe('describeMediaFailure', () => {
  it('classifies not-configured as unavailable', () => {
    expect(describeMediaFailure(new AiMediaExecutionError('not-configured', 'x'))).toMatchObject({
      kind: 'unavailable',
    });
  });

  it('classifies other codes as provider failures', () => {
    expect(describeMediaFailure(new AiMediaExecutionError('upstream', 'x'))).toMatchObject({
      kind: 'provider',
      reason: 'upstream',
    });
  });

  it('returns null for an unknown error', () => {
    expect(describeMediaFailure(new Error('x'))).toBeNull();
  });
});
