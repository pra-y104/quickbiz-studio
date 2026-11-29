/**
 * Database-backed wallet ledger.
 *
 * Implements the `WalletLedger` port over the service-role Supabase client. Each
 * method maps to a SECURITY DEFINER function in `supabase/migrations/0004..0007`
 * that enforces the money invariants (no overdraft, idempotency, single
 * currency, atomic debit+release) inside the database.
 *
 * `isConfigured()` is true only when the DB client is configured, so `/ai/run`
 * fails closed (never generates unpaid) until the service role is wired.
 */

import type { SupabaseDb } from '../db/client';
import type {
  ReserveInput,
  ReserveResult,
  UsageInput,
  WalletBalance,
  WalletLedger,
} from './ledger';

interface WalletRow {
  readonly id: string;
  readonly currency: string;
}

export class DbWalletLedger implements WalletLedger {
  readonly id = 'supabase';
  readonly #db: SupabaseDb;

  constructor(db: SupabaseDb) {
    this.#db = db;
  }

  isConfigured(): boolean {
    return this.#db.isConfigured();
  }

  async getBalance(userId: string): Promise<WalletBalance | null> {
    const rows = await this.#db.select<WalletRow>(
      'wallets',
      new URLSearchParams({ user_id: `eq.${userId}`, select: 'id,currency' }),
    );
    const wallet = rows[0];
    if (!wallet) return null;
    // wallet_balance_minor returns a scalar bigint (JSON number).
    const balanceMinor = await this.#db.rpc<number>('wallet_balance_minor', {
      p_wallet_id: wallet.id,
    });
    return { balanceMinor: Number(balanceMinor), currency: wallet.currency };
  }

  async reserve(input: ReserveInput): Promise<ReserveResult> {
    await this.#db.rpc('wallet_reserve', {
      p_id: input.idempotencyKey,
      p_amount_minor: input.amountMinor,
      p_currency: input.currency,
      p_reference: input.reference,
    });
    return { reservationId: input.idempotencyKey, duplicate: false };
  }

  async settle(reservationId: string, actualCostMinor: number): Promise<void> {
    await this.#db.rpc('wallet_settle_reservation', {
      p_reservation_id: reservationId,
      p_actual_cost_minor: actualCostMinor,
    });
  }

  async release(reservationId: string): Promise<void> {
    await this.#db.rpc('wallet_release_reservation', { p_reservation_id: reservationId });
  }

  async recordUsage(input: UsageInput): Promise<void> {
    await this.#db.rpc('ai_usage_record', {
      p_id: crypto.randomUUID(),
      p_user_id: input.userId,
      p_tool: input.tool,
      p_outcome: input.outcome,
      p_credits_minor: input.creditsMinor,
      p_currency: input.currency,
      p_reference: input.reference,
      p_provider_id: input.providerId ?? null,
      p_latency_ms: input.latencyMs ?? null,
    });
  }
}
