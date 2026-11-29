import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Admin wallet adjustment tests. Proves the route is admin-only, audited (calls
 * wallet_adjust_admin with the actor id), validated, and fail-closed when the DB
 * is unconfigured.
 */

const state = vi.hoisted(() => ({
  configured: true,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
}));

vi.mock('../db/client', () => {
  const db = {
    id: 'fake',
    isConfigured: () => state.configured,
    async rpc(fn: string, args: Record<string, unknown>) {
      state.rpcCalls.push({ fn, args });
      return null;
    },
    async select() {
      return [];
    },
    async insert() {
      return [];
    },
    async update() {
      return [];
    },
    async remove() {
      return undefined;
    },
  };
  return { createSupabaseDb: () => db, DbError: class extends Error {}, UnconfiguredDb: class {} };
});

const JWT_SECRET = 'test-secret-value-that-is-long-enough';
const secretKey = new TextEncoder().encode(JWT_SECRET);

function token(subject: string, email: string): Promise<string> {
  return new SignJWT({ email, role: 'authenticated', email_verified: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

const env = () => testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET, ADMIN_EMAILS: 'admin@example.com' });

function post(jwt: string, body: unknown) {
  return createApp().request(
    '/api/v1/admin/wallet/adjust',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt}` },
      body: JSON.stringify(body),
    },
    env(),
  );
}

beforeEach(() => {
  state.configured = true;
  state.rpcCalls = [];
});

describe('POST /admin/wallet/adjust', () => {
  it('rejects a non-admin (403)', async () => {
    const res = await post(await token('u1', 'user@example.com'), {
      userId: 'e21f8b6e-7395-4807-af99-bf9fc5ecf41c',
      amountMinor: 100,
      currency: 'USD',
      reason: 'test',
    });
    expect(res.status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('fails closed (503) when the database is unconfigured', async () => {
    state.configured = false;
    const res = await post(await token('admin', 'admin@example.com'), {
      userId: 'e21f8b6e-7395-4807-af99-bf9fc5ecf41c',
      amountMinor: 100,
      currency: 'USD',
      reason: 'test',
    });
    expect(res.status).toBe(503);
  });

  it('records an audited adjustment with the admin actor id', async () => {
    const res = await post(await token('admin', 'admin@example.com'), {
      userId: 'e21f8b6e-7395-4807-af99-bf9fc5ecf41c',
      amountMinor: 500,
      currency: 'USD',
      reason: 'goodwill credit',
    });
    expect(res.status).toBe(200);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0]!.fn).toBe('wallet_adjust_admin');
    expect(state.rpcCalls[0]!.args).toMatchObject({
      p_amount_minor: 500,
      p_actor_id: 'admin',
      p_reason: 'goodwill credit',
    });
  });

  it('rejects a zero amount (validation)', async () => {
    const res = await post(await token('admin', 'admin@example.com'), {
      userId: 'e21f8b6e-7395-4807-af99-bf9fc5ecf41c',
      amountMinor: 0,
      currency: 'USD',
      reason: 'test',
    });
    expect(res.status).toBe(422);
    expect(state.rpcCalls).toHaveLength(0);
  });
});
