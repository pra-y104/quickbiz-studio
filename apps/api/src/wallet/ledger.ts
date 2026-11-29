/**
 * Wallet / credit ledger port.
 *
 * The API never touches Postgres directly. AI charging, refunds and usage go
 * through this interface, which is implemented with service-role SQL functions
 * (`supabase/migrations/0004_wallet.sql`, `0005_payments.sql`, `0006_audit.sql`).
 *
 * Money is integer **minor units** (credits) of one ISO currency. Balances are
 * derived from an append-only ledger; this port only orchestrates the calls.
 *
 * No implementation ships in this build: the migrations are prepared but not
 * applied and the Worker has no database client. `UnconfiguredWalletLedger`
 * therefore reports `isConfigured() === false`, and `/ai/run` fails closed
 * (never generates unpaid) whenever the wallet is unconfigured.
 */

/** A wallet's current balance. `null` balance means "no wallet yet". */
export interface WalletBalance {
  readonly balanceMinor: number;
  readonly currency: string;
}

export interface ReserveInput {
  readonly userId: string;
  /** Idempotency key: a repeated reserve with the same key is a no-op. */
  readonly idempotencyKey: string;
  readonly amountMinor: number;
  readonly currency: string;
  /** Free-form reference (tool slug + run id) for the ledger entry. */
  readonly reference: string;
}

export interface ReserveResult {
  readonly reservationId: string;
  /** True when this reserve matched an existing reservation (idempotent replay). */
  readonly duplicate: boolean;
}

export type AiUsageOutcome = 'success' | 'failed';

export interface UsageInput {
  readonly userId: string;
  readonly tool: string;
  readonly outcome: AiUsageOutcome;
  readonly creditsMinor: number;
  readonly currency: string;
  readonly reference: string;
  readonly providerId?: string;
  readonly latencyMs?: number;
}

export interface WalletLedger {
  readonly id: string;
  isConfigured(): boolean;
  /** Current balance, or null when the user has no wallet. */
  getBalance(userId: string): Promise<WalletBalance | null>;
  /** Atomically hold funds. Idempotent by `idempotencyKey`. */
  reserve(input: ReserveInput): Promise<ReserveResult>;
  /** Release the hold and debit the actual cost (atomic). */
  settle(reservationId: string, actualCostMinor: number): Promise<void>;
  /** Release the hold without spending (failure path). */
  release(reservationId: string): Promise<void>;
  /** Record a usage-history row (charge, refund or failure). */
  recordUsage(input: UsageInput): Promise<void>;
}

/**
 * Fail-closed ledger used until the wallet migration is applied and a
 * service-role database client is wired. It never moves money and reports
 * `isConfigured() === false`, so callers must check before reserving.
 */
export class UnconfiguredWalletLedger implements WalletLedger {
  readonly id = 'unconfigured';

  isConfigured(): boolean {
    return false;
  }

  async getBalance(_userId: string): Promise<WalletBalance | null> {
    return null;
  }

  async reserve(_input: ReserveInput): Promise<ReserveResult> {
    throw new Error('wallet ledger is not configured');
  }

  async settle(_reservationId: string, _actualCostMinor: number): Promise<void> {
    // No database is wired.
  }

  async release(_reservationId: string): Promise<void> {
    // No database is wired.
  }

  async recordUsage(_input: UsageInput): Promise<void> {
    // No database is wired.
  }
}

export const defaultWalletLedger: WalletLedger = new UnconfiguredWalletLedger();
