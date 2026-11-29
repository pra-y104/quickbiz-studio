/**
 * Supabase service-role database client.
 *
 * The API never talks to Postgres directly. It calls the SECURITY DEFINER
 * functions defined in `supabase/migrations/0004..0007` over PostgREST's RPC
 * endpoint, using the service-role key. The service-role key is server-only and
 * is never returned to a browser.
 *
 * Fail closed: when `SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` is missing the
 * client is `UnconfiguredDb` (`isConfigured() === false`) and every call throws,
 * so callers (wallet/payment ledgers) stop rather than silently no-op.
 *
 * Every call takes an injectable `fetch` so the client is fully testable without
 * a real database or network.
 */

import type { Bindings } from '../config/env';

export interface SupabaseDb {
  readonly id: string;
  isConfigured(): boolean;
  /** Call a Postgres function via PostgREST RPC. Returns the raw JSON result. */
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  /** Read rows from a table with a PostgREST query string (service role). */
  select<T>(table: string, params: URLSearchParams): Promise<T[]>;
  /** Insert a row (service role). Returns the inserted row(s). */
  insert<T>(table: string, row: Record<string, unknown>): Promise<T[]>;
  /** Update rows matching `id` (service role). Returns the updated row(s). */
  update<T>(table: string, id: string, patch: Record<string, unknown>): Promise<T[]>;
  /** Delete the row matching `id` (service role). */
  remove(table: string, id: string): Promise<void>;
}

/** A database/RPC failure with the HTTP status and optional PostgREST code. */
export class DbError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'DbError';
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

export class UnconfiguredDb implements SupabaseDb {
  readonly id = 'unconfigured';

  isConfigured(): boolean {
    return false;
  }

  async rpc<T>(_fn: string, _args: Record<string, unknown>): Promise<T> {
    throw new DbError('database is not configured', 503);
  }

  async select<T>(_table: string, _params: URLSearchParams): Promise<T[]> {
    throw new DbError('database is not configured', 503);
  }

  async insert<T>(_table: string, _row: Record<string, unknown>): Promise<T[]> {
    throw new DbError('database is not configured', 503);
  }

  async update<T>(_table: string, _id: string, _patch: Record<string, unknown>): Promise<T[]> {
    throw new DbError('database is not configured', 503);
  }

  async remove(_table: string, _id: string): Promise<void> {
    throw new DbError('database is not configured', 503);
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Build a client from bindings. Returns `UnconfiguredDb` when the service role
 * or URL is absent, so a misconfigured deployment fails closed everywhere.
 */
export function createSupabaseDb(bindings: Bindings, fetchImpl?: FetchLike): SupabaseDb {
  const url = bindings.SUPABASE_URL?.trim();
  const key = bindings.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return new UnconfiguredDb();

  const base = url.replace(/\/$/, '');
  const doFetch: FetchLike = fetchImpl ?? ((input, init) => fetch(input, init));
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };

  async function parse(res: Response): Promise<unknown> {
    const text = await res.text();
    if (!res.ok) {
      let code: string | undefined;
      let message = `database request failed (${res.status})`;
      try {
        const body = JSON.parse(text) as { code?: string; message?: string };
        code = body.code;
        if (body.message) message = body.message;
      } catch {
        // keep the generic message; never surface the raw body
      }
      throw new DbError(message, res.status, code);
    }
    return text.length > 0 ? (JSON.parse(text) as unknown) : null;
  }

  return {
    id: 'supabase',
    isConfigured: () => true,
    async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
      const res = await doFetch(`${base}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(args),
      });
      return (await parse(res)) as T;
    },
    async select<T>(table: string, params: URLSearchParams): Promise<T[]> {
      const query = params.toString();
      const res = await doFetch(`${base}/rest/v1/${table}${query ? `?${query}` : ''}`, {
        method: 'GET',
        headers,
      });
      return (await parse(res)) as T[];
    },
    async insert<T>(table: string, row: Record<string, unknown>): Promise<T[]> {
      const res = await doFetch(`${base}/rest/v1/${table}`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify(row),
      });
      return (await parse(res)) as T[];
    },
    async update<T>(table: string, id: string, patch: Record<string, unknown>): Promise<T[]> {
      const res = await doFetch(`${base}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      });
      return (await parse(res)) as T[];
    },
    async remove(table: string, id: string): Promise<void> {
      const res = await doFetch(`${base}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
      await parse(res);
    },
  };
}
