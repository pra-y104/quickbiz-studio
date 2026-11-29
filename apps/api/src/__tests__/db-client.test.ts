import { describe, expect, it, vi } from 'vitest';
import { createSupabaseDb, DbError, UnconfiguredDb } from '../db/client';
import { testEnv } from './test-env';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

type FetchMock = ReturnType<typeof vi.fn>;

function configuredDb(fetchImpl: FetchMock) {
  return createSupabaseDb(
    testEnv({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key' }),
    fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>,
  );
}

describe('Supabase DB client', () => {
  it('is unconfigured (fail closed) without a service role or URL', async () => {
    const db = createSupabaseDb(testEnv());
    expect(db.isConfigured()).toBe(false);
    await expect(db.rpc('x', {})).rejects.toBeInstanceOf(DbError);
    await expect(db.select('x', new URLSearchParams())).rejects.toBeInstanceOf(DbError);
    expect(new UnconfiguredDb().isConfigured()).toBe(false);
  });

  it('calls an RPC function with the service-role headers and returns JSON', async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) => jsonResponse(42));
    const db = configuredDb(fetchImpl);

    expect(db.isConfigured()).toBe(true);
    const result = await db.rpc<number>('wallet_balance_minor', { p_wallet_id: 'w1' });

    expect(result).toBe(42);
    const call = fetchImpl.mock.calls[0]!;
    expect(String(call[0])).toContain('/rest/v1/rpc/wallet_balance_minor');
    expect(call[1]!.method).toBe('POST');
    const headers = call[1]!.headers as Record<string, string>;
    expect(headers.apikey).toBe('service-key');
    expect(headers.Authorization).toBe('Bearer service-key');
  });

  it('selects rows with a query string', async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) =>
      jsonResponse([{ id: 'w1', currency: 'USD' }]),
    );
    const db = configuredDb(fetchImpl);

    const rows = await db.select('wallets', new URLSearchParams({ user_id: 'eq.u1' }));
    expect(rows).toEqual([{ id: 'w1', currency: 'USD' }]);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('wallets?user_id=eq.u1');
  });

  it('inserts, updates and deletes with the right verbs', async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) =>
      jsonResponse([{ id: 'p1' }]),
    );
    const db = configuredDb(fetchImpl);

    await db.insert('projects', { user_id: 'u1' });
    expect(fetchImpl.mock.calls[0]![1]!.method).toBe('POST');

    await db.update('projects', 'p1', { title: 'x' });
    expect(fetchImpl.mock.calls[1]![1]!.method).toBe('PATCH');

    await db.remove('projects', 'p1');
    expect(fetchImpl.mock.calls[2]![1]!.method).toBe('DELETE');
  });

  it('maps a non-2xx response to a DbError without leaking the body', async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) =>
      jsonResponse({ code: '42501', message: 'permission denied for table wallets' }, 403),
    );
    const db = configuredDb(fetchImpl);

    const error = await db.select('wallets', new URLSearchParams()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbError);
    expect((error as DbError).status).toBe(403);
    expect((error as DbError).code).toBe('42501');
  });
});
