/**
 * Resolve the active payment ledger from the environment.
 *
 * When the service-role database is configured, returns a database-backed
 * ledger; otherwise the fail-closed `UnconfiguredPaymentLedger` so a webhook is
 * acknowledged but never settles money.
 */

import type { Bindings } from '../config/env';
import { createSupabaseDb } from '../db/client';
import { defaultPaymentLedger, type PaymentLedger } from './ledger';
import { DbPaymentLedger } from './ledger-db';

export function resolvePaymentLedger(
  bindings: Bindings,
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>,
): PaymentLedger {
  const db = createSupabaseDb(bindings, fetchImpl);
  return db.isConfigured() ? new DbPaymentLedger(db) : defaultPaymentLedger;
}
