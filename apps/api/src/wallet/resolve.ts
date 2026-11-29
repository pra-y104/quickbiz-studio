/**
 * Resolve the active wallet ledger from the environment.
 *
 * When the service-role database is configured, returns a database-backed
 * ledger; otherwise the fail-closed `UnconfiguredWalletLedger` so `/ai/run`
 * never generates unpaid.
 */

import type { Bindings } from '../config/env';
import { createSupabaseDb } from '../db/client';
import { defaultWalletLedger, type WalletLedger } from './ledger';
import { DbWalletLedger } from './ledger-db';

export function resolveWalletLedger(
  bindings: Bindings,
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>,
): WalletLedger {
  const db = createSupabaseDb(bindings, fetchImpl);
  return db.isConfigured() ? new DbWalletLedger(db) : defaultWalletLedger;
}
