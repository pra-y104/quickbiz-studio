/**
 * Database-backed payment ledger.
 *
 * Implements the `PaymentLedger` port over the service-role Supabase client. Each
 * method maps to a SECURITY DEFINER function in `supabase/migrations/0005` that
 * enforces exactly-once settlement, replay protection and ownership inside the
 * database.
 *
 * `isConfigured()` is true only when the DB client is configured, so the webhook
 * acknowledges but never settles money until the service role is wired.
 */

import type { SupabaseDb } from '../db/client';
import type { PaymentEventInput, PaymentLedger, PaymentRecord, RefundRecordInput } from './ledger';

interface PaymentRow {
  readonly reference: string;
  readonly user_id: string;
  readonly status: string;
  readonly amount_minor: number;
  readonly currency: string;
}

export class DbPaymentLedger implements PaymentLedger {
  readonly id = 'supabase';
  readonly #db: SupabaseDb;

  constructor(db: SupabaseDb) {
    this.#db = db;
  }

  isConfigured(): boolean {
    return this.#db.isConfigured();
  }

  async recordEvent(event: PaymentEventInput): Promise<{ duplicate: boolean }> {
    // payment_store_event returns true when inserted, false on a matching replay.
    const inserted = await this.#db.rpc<boolean>('payment_store_event', {
      p_provider: event.provider,
      p_provider_event_id: event.providerEventId,
      p_type: event.type,
      p_reference: event.reference,
      p_status: event.status,
      p_payload: event.payload,
    });
    return { duplicate: inserted === false };
  }

  async settle(reference: string): Promise<void> {
    await this.#db.rpc('payment_settle', { p_reference: reference });
  }

  async fail(reference: string): Promise<void> {
    await this.#db.rpc('payment_fail', { p_reference: reference });
  }

  async getPayment(reference: string): Promise<PaymentRecord | null> {
    const rows = await this.#db.select<PaymentRow>(
      'payments',
      new URLSearchParams({
        reference: `eq.${reference}`,
        select: 'reference,user_id,status,amount_minor,currency',
      }),
    );
    const row = rows[0];
    if (!row) return null;
    return {
      reference: row.reference,
      userId: row.user_id,
      status: row.status,
      amountMinor: Number(row.amount_minor),
      currency: row.currency,
    };
  }

  async recordRefund(input: RefundRecordInput): Promise<void> {
    await this.#db.rpc('payment_refund', {
      p_reference: input.reference,
      p_refund_reference: input.refundReference,
      p_refund_amount_minor: input.amountMinor,
    });
  }
}
