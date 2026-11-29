/**
 * Customer wallet and transaction history.
 *
 * Every route is authenticated and **scoped to the verified token's user id** —
 * the user id is never read from the body, query or headers, so one customer can
 * never read another customer's wallet or ledger (IDOR protection).
 *
 * Reads go through the service-role DB client (RLS is bypassed for the service
 * role, so ownership is enforced here by the `user_id = auth.userId` filter). When
 * the database is not configured the routes fail closed with 503 rather than
 * returning invented data.
 */

import { Hono, type Context } from 'hono';
import { createSupabaseDb } from '../db/client';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../lib/errors';
import { ok } from '../lib/response';
import type { AppContext } from '../types/context';

export const walletRoutes = new Hono<AppContext>();

walletRoutes.use('*', requireAuth);

interface WalletRow {
  readonly id: string;
  readonly currency: string;
}

interface EntryRow {
  readonly id: string;
  readonly kind: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly reference: string;
  readonly created_at: string;
}

/** Map a ledger entry kind to a customer-facing status. */
function entryStatus(kind: string): string {
  switch (kind) {
    case 'credit':
      return 'success';
    case 'debit':
      return 'success';
    case 'refund':
      return 'refunded';
    case 'reserve':
      return 'pending';
    case 'release':
      return 'released';
    case 'compensation':
      return 'success';
    default:
      return 'success';
  }
}

function requireDb(c: Context<AppContext>) {
  const db = createSupabaseDb(c.env);
  if (!db.isConfigured()) {
    throw AppError.unavailable('Wallet history is not available in this build.');
  }
  return db;
}

/** Resolve the caller's wallet id, or null when they have no wallet yet. */
async function walletIdFor(db: ReturnType<typeof createSupabaseDb>, userId: string) {
  const rows = await db.select<WalletRow>(
    'wallets',
    new URLSearchParams({ user_id: `eq.${userId}`, select: 'id,currency' }),
  );
  return rows[0] ?? null;
}

/** GET /wallet — the caller's balance, reserved and available amounts. */
walletRoutes.get('/', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const db = requireDb(c);

  const wallet = await walletIdFor(db, auth.userId);
  if (!wallet) {
    return ok(c, {
      hasWallet: false,
      balanceMinor: 0,
      reservedMinor: 0,
      availableMinor: 0,
      currency: 'USD',
    });
  }

  const [balanceMinor, reservedMinor] = await Promise.all([
    db.rpc<number>('wallet_balance_minor', { p_wallet_id: wallet.id }),
    db.rpc<number>('wallet_reserved_minor', { p_wallet_id: wallet.id }),
  ]);
  const balance = Number(balanceMinor);
  const reserved = Number(reservedMinor);
  return ok(c, {
    hasWallet: true,
    currency: wallet.currency,
    balanceMinor: balance,
    reservedMinor: reserved,
    availableMinor: Math.max(0, balance - reserved),
  });
});

/** GET /wallet/transactions — paginated, filterable ledger for the caller only. */
walletRoutes.get('/transactions', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const db = requireDb(c);

  const wallet = await walletIdFor(db, auth.userId);
  if (!wallet) return ok(c, { items: [], total: 0, page: 1, pageSize: 20 });

  const page = Math.max(1, Number(c.req.query('page') ?? '1') || 1);
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query('pageSize') ?? '20') || 20));
  const kind = c.req.query('kind');
  const search = c.req.query('search')?.trim();

  const params = new URLSearchParams({
    wallet_id: `eq.${wallet.id}`,
    select: 'id,kind,amount_minor,currency,reference,created_at',
    order: 'created_at.desc',
    limit: String(pageSize),
    offset: String((page - 1) * pageSize),
  });
  if (kind) params.set('kind', `eq.${kind}`);
  if (search) params.set('reference', `ilike.*${search}*`);

  const rows = await db.select<EntryRow>('wallet_entries', params);
  const items = rows.map((row) => ({
    id: row.id,
    type: row.kind,
    status: entryStatus(row.kind),
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    reference: row.reference,
    createdAt: row.created_at,
  }));

  return ok(c, { items, total: items.length, page, pageSize });
});

/** GET /wallet/transactions/:id — one entry, only if it belongs to the caller. */
walletRoutes.get('/transactions/:id', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const db = requireDb(c);

  const wallet = await walletIdFor(db, auth.userId);
  if (!wallet) throw AppError.notFound('That transaction could not be found.');

  const id = c.req.param('id');
  const rows = await db.select<EntryRow>(
    'wallet_entries',
    new URLSearchParams({
      id: `eq.${id}`,
      wallet_id: `eq.${wallet.id}`,
      select: 'id,kind,amount_minor,currency,reference,created_at',
    }),
  );
  const row = rows[0];
  if (!row) throw AppError.notFound('That transaction could not be found.');

  return ok(c, {
    id: row.id,
    type: row.kind,
    status: entryStatus(row.kind),
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    reference: row.reference,
    createdAt: row.created_at,
  });
});
