import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Route-level billing tests.
 *
 * A fake adapter (so availability is "configured") and a fake wallet ledger are
 * injected via module mocks. This proves the /ai/run route itself:
 *   * fails closed when no price is approved;
 *   * fails closed when the wallet is unconfigured (no unpaid generation);
 *   * returns 402 when the balance is too low;
 *   * charges exactly once and settles on success;
 *   * refunds/releases and never charges on a provider failure.
 */

const state = vi.hoisted(() => ({
  walletConfigured: true,
  balance: 100,
  failGeneration: false,
  reserveCalls: 0,
  settleCalls: 0,
  releaseCalls: 0,
  usage: [] as string[],
}));

vi.mock('../ai/adapters', () => {
  const provider = {
    id: 'fake',
    label: 'Fake provider',
    defaultModel: 'fake-1',
    isConfigured: () => true,
    generate: async () => {
      if (state.failGeneration) throw new Error('provider exploded');
      return {
        text: JSON.stringify({
          title: 'A title',
          sections: [{ heading: 'One', body: 'Body text.' }],
        }),
        providerId: 'fake',
        model: 'fake-1',
        finishReason: 'stop',
      };
    },
  };
  const registry = {
    get: () => provider,
    list: () => [provider],
    configured: () => [provider],
    require: () => provider,
  };
  return { buildAdapterRegistry: () => ({ registry, considered: ['fake'] }) };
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

async function signToken(): Promise<string> {
  return new SignJWT({ email: 'ada@example.com', role: 'authenticated', email_verified: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('demo-user-id')
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

const writerInput = {
  documentType: 'email',
  topic: 'A practical guide to opening a small bakery in Lagos',
  tone: 'friendly',
  length: 'medium',
  language: 'en',
};

function env(overrides: Record<string, string> = {}) {
  return testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET, ...overrides });
}

function post(token: string, body: unknown, environment = env()) {
  return createApp().request(
    '/api/v1/ai/run',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    },
    environment,
  );
}

beforeEach(() => {
  state.walletConfigured = true;
  state.balance = 100;
  state.failGeneration = false;
  state.reserveCalls = 0;
  state.settleCalls = 0;
  state.releaseCalls = 0;
  state.usage = [];
});

describe('POST /api/v1/ai/run billing', () => {
  it('fails closed (503) when no price is approved, without reserving', async () => {
    const token = await signToken();
    const response = await post(token, { tool: 'ai-writer', input: writerInput }, env());

    expect(response.status).toBe(503);
    expect(state.reserveCalls).toBe(0);
    expect(state.settleCalls).toBe(0);
  });

  it('fails closed (503) when the wallet is unconfigured, without reserving', async () => {
    state.walletConfigured = false;
    const token = await signToken();
    const response = await post(
      token,
      { tool: 'ai-writer', input: writerInput },
      env({ AI_CREDIT_PRICES: '{"ai-writer":2}' }),
    );

    expect(response.status).toBe(503);
    expect(state.reserveCalls).toBe(0);
  });

  it('returns 402 when the balance is below the approved price', async () => {
    state.balance = 1;
    const token = await signToken();
    const response = await post(
      token,
      { tool: 'ai-writer', input: writerInput },
      env({ AI_CREDIT_PRICES: '{"ai-writer":2}' }),
    );

    expect(response.status).toBe(402);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('PAYMENT_REQUIRED');
    expect(state.reserveCalls).toBe(0);
  });

  it('charges once and settles on a successful run', async () => {
    const token = await signToken();
    const response = await post(
      token,
      { tool: 'ai-writer', input: writerInput },
      env({ AI_CREDIT_PRICES: '{"ai-writer":2}' }),
    );

    expect(response.status).toBe(200);
    expect(state.reserveCalls).toBe(1);
    expect(state.settleCalls).toBe(1);
    expect(state.releaseCalls).toBe(0);
    expect(state.usage).toEqual(['success']);
  });

  it('releases the hold and never charges when generation fails', async () => {
    state.failGeneration = true;
    const token = await signToken();
    const response = await post(
      token,
      { tool: 'ai-writer', input: writerInput },
      env({ AI_CREDIT_PRICES: '{"ai-writer":2}' }),
    );

    expect(response.status).toBe(502);
    expect(state.reserveCalls).toBe(1);
    expect(state.settleCalls).toBe(0);
    expect(state.releaseCalls).toBe(1);
    expect(state.usage).toEqual(['failed']);
  });

  it('does not reserve again when the same idempotency key is replayed', async () => {
    const token = await signToken();
    const environment = env({ AI_CREDIT_PRICES: '{"ai-writer":2}' });
    const body = JSON.stringify({ tool: 'ai-writer', input: writerInput });

    const first = await createApp().request(
      '/api/v1/ai/run',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'idempotency-key': 'run-abc',
        },
        body,
      },
      environment,
    );
    const second = await createApp().request(
      '/api/v1/ai/run',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'idempotency-key': 'run-abc',
        },
        body,
      },
      environment,
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    // Only the first request reserved and settled.
    expect(state.reserveCalls).toBe(1);
    expect(state.settleCalls).toBe(1);
  });
});
