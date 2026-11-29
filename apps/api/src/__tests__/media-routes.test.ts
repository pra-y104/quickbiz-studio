import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Route-level tests for the AI image/video generation endpoints.
 *
 * A fake media adapter and a fake wallet ledger are injected via module mocks so
 * the routes can be exercised without a real provider or database. These prove:
 *   * status is honest when nothing is configured;
 *   * generate requires auth and a verified email;
 *   * generate fails closed (503) with no provider;
 *   * generate fails closed (503) with no approved price (no unpaid generation);
 *   * returns 402 when the balance is too low;
 *   * charges exactly once and settles on success, returning real bytes;
 *   * refunds/releases and never charges on a provider failure.
 */

const state = vi.hoisted(() => ({
  configured: true,
  walletConfigured: true,
  balance: 100,
  failGeneration: false,
  reserveCalls: 0,
  settleCalls: 0,
  releaseCalls: 0,
  usage: [] as string[],
}));

vi.mock('../ai/media/adapters', () => {
  const provider = {
    id: 'fake-image',
    label: 'Fake media provider',
    defaultModel: 'fake-media-1',
    kinds: ['image', 'video'],
    isConfigured: () => state.configured,
    generate: async (request: { kind: string }) => {
      if (state.failGeneration) throw new Error('provider exploded');
      return {
        kind: request.kind,
        providerId: 'fake-image',
        model: 'fake-media-1',
        bytes: new Uint8Array([1, 2, 3, 4]),
        mimeType: request.kind === 'image' ? 'image/png' : 'video/webm',
        width: request.kind === 'image' ? 512 : null,
        height: request.kind === 'image' ? 512 : null,
        durationSeconds: request.kind === 'video' ? 4 : null,
      };
    },
  };
  const registry = {
    get: () => provider,
    list: () => (state.configured ? [provider] : []),
    configured: () => (state.configured ? [provider] : []),
    configuredFor: () => (state.configured ? [provider] : []),
  };
  return { buildMediaAdapterRegistry: () => ({ registry }) };
});

vi.mock('../wallet/ledger', () => {
  const wallet = {
    id: 'fake',
    isConfigured: () => state.walletConfigured,
    getBalance: async () => ({ balanceMinor: state.balance, currency: 'USD' }),
    reserve: async () => {
      state.reserveCalls += 1;
      return { reservationId: 'res-1', duplicate: false };
    },
    settle: async () => {
      state.settleCalls += 1;
    },
    release: async () => {
      state.releaseCalls += 1;
    },
    recordUsage: async (input: { outcome: string }) => {
      state.usage.push(input.outcome);
    },
  };
  return { defaultWalletLedger: wallet, UnconfiguredWalletLedger: class {} };
});

const JWT_SECRET = 'test-secret-value-that-is-long-enough';
const secretKey = new TextEncoder().encode(JWT_SECRET);

async function signToken(emailVerified = true): Promise<string> {
  return new SignJWT({
    email: 'ada@example.com',
    role: 'authenticated',
    ...(emailVerified ? { email_verified: true } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('demo-user-id')
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

function env(overrides = {}) {
  return testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET, ...overrides });
}

function post(url: string, token: string | null, body: unknown, environment = env()) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return createApp().request(
    url,
    { method: 'POST', headers, body: JSON.stringify(body) },
    environment,
  );
}

beforeEach(() => {
  state.configured = true;
  state.walletConfigured = true;
  state.balance = 100;
  state.failGeneration = false;
  state.reserveCalls = 0;
  state.settleCalls = 0;
  state.releaseCalls = 0;
  state.usage = [];
});

describe('GET /api/v1/ai/image|video/status', () => {
  it('reports unconfigured when no media adapter is registered', async () => {
    state.configured = false;
    const app = createApp();
    const res = await app.request('/api/v1/ai/image/status', {}, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { configured: boolean; creditCost: number | null } };
    expect(body.data.configured).toBe(false);
    expect(body.data.creditCost).toBeNull();
  });

  it('reports configured with a provider but a null price until approved', async () => {
    const app = createApp();
    const res = await app.request('/api/v1/ai/video/status', {}, env());
    const body = (await res.json()) as {
      data: { configured: boolean; creditCost: number | null; providers: unknown[] };
    };
    expect(body.data.configured).toBe(true);
    expect(body.data.creditCost).toBeNull();
    expect(body.data.providers.length).toBe(1);
  });

  it('reflects an approved price from AI_MEDIA_CREDIT_PRICES', async () => {
    const app = createApp();
    const res = await app.request(
      '/api/v1/ai/image/status',
      {},
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' }),
    );
    const body = (await res.json()) as { data: { creditCost: number | null } };
    expect(body.data.creditCost).toBe(4);
  });
});

describe('POST /api/v1/ai/image/generate', () => {
  it('requires authentication', async () => {
    const res = await post('/api/v1/ai/image/generate', null, { prompt: 'a cat' });
    expect(res.status).toBe(401);
  });

  it('refuses an unverified email when verification is required', async () => {
    const token = await signToken(false);
    const res = await post('/api/v1/ai/image/generate', token, { prompt: 'a cat' });
    expect(res.status).toBe(403);
  });

  it('fails closed (503) when no media provider is configured', async () => {
    state.configured = false;
    const token = await signToken();
    const res = await post(
      '/api/v1/ai/image/generate',
      token,
      { prompt: 'a cat' },
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' }),
    );
    expect(res.status).toBe(503);
    expect(state.reserveCalls).toBe(0);
  });

  it('fails closed (503) when no price is approved (no unpaid generation)', async () => {
    const token = await signToken();
    const res = await post('/api/v1/ai/image/generate', token, { prompt: 'a cat' });
    expect(res.status).toBe(503);
    expect(state.reserveCalls).toBe(0);
  });

  it('returns 402 when the balance is too low', async () => {
    state.balance = 1;
    const token = await signToken();
    const res = await post(
      '/api/v1/ai/image/generate',
      token,
      { prompt: 'a cat' },
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' }),
    );
    expect(res.status).toBe(402);
    expect(state.reserveCalls).toBe(0);
  });

  it('validates the request body', async () => {
    const token = await signToken();
    const res = await post(
      '/api/v1/ai/image/generate',
      token,
      { prompt: '' },
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' }),
    );
    expect(res.status).toBe(422);
  });

  it('charges once, settles, and returns real bytes on success', async () => {
    const token = await signToken();
    const res = await post(
      '/api/v1/ai/image/generate',
      token,
      { prompt: 'a cat', width: 512, height: 512 },
      env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { bytesBase64: string; mimeType: string; metadata: { providerId: string } };
    };
    expect(body.data.mimeType).toBe('image/png');
    expect(body.data.bytesBase64).toBe(Buffer.from([1, 2, 3, 4]).toString('base64'));
    expect(state.reserveCalls).toBe(1);
    expect(state.settleCalls).toBe(1);
    expect(state.releaseCalls).toBe(0);
    expect(state.usage).toEqual(['success']);
  });

  it('refunds/releases and never charges on a provider failure', async () => {
    state.failGeneration = true;
    const token = await signToken();
    const res = await post(
      '/api/v1/ai/video/generate',
      token,
      { prompt: 'a drone shot', durationSeconds: 4 },
      env({ AI_MEDIA_CREDIT_PRICES: '{"video":20}' }),
    );
    expect(res.status).toBe(502);
    expect(state.reserveCalls).toBe(1);
    expect(state.settleCalls).toBe(0);
    expect(state.releaseCalls).toBe(1);
    expect(state.usage).toEqual(['failed']);
  });

  it('replays a cached response for the same idempotency key', async () => {
    const token = await signToken();
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': 'img-1',
    };
    const environment = env({ AI_MEDIA_CREDIT_PRICES: '{"image":4}' });
    const first = await createApp().request(
      '/api/v1/ai/image/generate',
      { method: 'POST', headers, body: JSON.stringify({ prompt: 'a cat' }) },
      environment,
    );
    expect(first.status).toBe(200);
    const second = await createApp().request(
      '/api/v1/ai/image/generate',
      { method: 'POST', headers, body: JSON.stringify({ prompt: 'a cat' }) },
      environment,
    );
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    // Only one reservation across both calls.
    expect(state.reserveCalls).toBe(1);
  });
});
