import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Wallet route tests with a mocked service-role DB client. Proves:
 *   * fail closed (503) when the DB is unconfigured;
 *   * balance is derived from the ledger;
 *   * transaction history is scoped to the caller's wallet (IDOR protection);
 *   * a caller cannot read another user's entry (404).
 */

const state = vi.hoisted(() => ({
  configured: true,
  wallets: {} as Record<string, { id: string; currency: string }>,
  balances: {} as Record<string, number>,
  reserved: {} as Record<string, number>,
  entries: {} as Record<
    string,
    {
      id: string;
      kind: string;
      amount_minor: number;
      currency: string;
      reference: string;
      created_at: string;
    }[]
  >,
}));

vi.mock('../db/client', () => {
  const db = {
    id: 'fake',
    isConfigured: () => state.configured,
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === 'wallet_balance_minor') return state.balances[String(args.p_wallet_id)] ?? 0;
      if (fn === 'wallet_reserved_minor') return state.reserved[String(args.p_wallet_id)] ?? 0;
      return null;
    },
    async select(table: string, params: URLSearchParams) {
      if (table === 'wallets') {
        const uid = (params.get('user_id') ?? '').replace('eq.', '');
        const w = state.wallets[uid];
        return w ? [w] : [];
      }
      if (table === 'wallet_entries') {
        const wid = (params.get('wallet_id') ?? '').replace('eq.', '');
        const id = params.get('id');
        let rows = (state.entries[wid] ?? []).filter((r) =>
          id ? r.id === id.replace('eq.', '') : true,
        );
        const kind = params.get('kind');
        if (kind) rows = rows.filter((r) => r.kind === kind.replace('eq.', ''));
        return rows;
      }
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

function token(subject: string, email = 'ada@example.com'): Promise<string> {
  return new SignJWT({ email, role: 'authenticated', email_verified: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

const env = (overrides: Record<string, string> = {}) =>
  testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET, ...overrides });

function get(path: string, jwt: string) {
  return createApp().request(path, { headers: { authorization: `Bearer ${jwt}` } }, env());
}

beforeEach(() => {
  state.configured = true;
  state.wallets = {
    'user-A': { id: 'wA', currency: 'USD' },
    'user-B': { id: 'wB', currency: 'USD' },
  };
  state.balances = { wA: 100, wB: 50 };
  state.reserved = { wA: 20, wB: 0 };
  state.entries = {
    wA: [
      {
        id: 'e1',
        kind: 'credit',
        amount_minor: 100,
        currency: 'USD',
        reference: 'payment:qb_1',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'e2',
        kind: 'reserve',
        amount_minor: 20,
        currency: 'USD',
        reference: 'ai-writer:r1',
        created_at: '2026-01-02T00:00:00Z',
      },
    ],
    wB: [
      {
        id: 'e3',
        kind: 'credit',
        amount_minor: 50,
        currency: 'USD',
        reference: 'payment:qb_2',
        created_at: '2026-01-03T00:00:00Z',
      },
    ],
  };
});

describe('wallet routes', () => {
  it('requires authentication', async () => {
    const res = await createApp().request('/api/v1/wallet', {}, env());
    expect(res.status).toBe(401);
  });

  it('fails closed (503) when the database is unconfigured', async () => {
    state.configured = false;
    const res = await get('/api/v1/wallet', await token('user-A'));
    expect(res.status).toBe(503);
  });

  it('reports balance, reserved and available for the caller', async () => {
    const res = await get('/api/v1/wallet', await token('user-A'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { balanceMinor: number; reservedMinor: number; availableMinor: number };
    };
    expect(body.data).toMatchObject({ balanceMinor: 100, reservedMinor: 20, availableMinor: 80 });
  });

  it('returns hasWallet:false for a user with no wallet', async () => {
    const res = await get('/api/v1/wallet', await token('user-C'));
    const body = (await res.json()) as { data: { hasWallet: boolean } };
    expect(body.data.hasWallet).toBe(false);
  });

  it('scopes transaction history to the caller (no IDOR)', async () => {
    const a = await get('/api/v1/wallet/transactions', await token('user-A'));
    const aBody = (await a.json()) as { data: { items: { id: string }[] } };
    expect(aBody.data.items.map((i) => i.id).sort()).toEqual(['e1', 'e2']);

    const b = await get('/api/v1/wallet/transactions', await token('user-B'));
    const bBody = (await b.json()) as { data: { items: { id: string }[] } };
    expect(bBody.data.items.map((i) => i.id)).toEqual(['e3']);
  });

  it('filters by kind', async () => {
    const res = await get('/api/v1/wallet/transactions?kind=credit', await token('user-A'));
    const body = (await res.json()) as { data: { items: { id: string }[] } };
    expect(body.data.items.map((i) => i.id)).toEqual(['e1']);
  });

  it('returns 404 for another user’s entry (IDOR)', async () => {
    const res = await get('/api/v1/wallet/transactions/e3', await token('user-A'));
    expect(res.status).toBe(404);
  });

  it('returns the caller’s own entry detail', async () => {
    const res = await get('/api/v1/wallet/transactions/e1', await token('user-A'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { id: string; status: string } };
    expect(body.data).toMatchObject({ id: 'e1', status: 'success' });
  });
});
