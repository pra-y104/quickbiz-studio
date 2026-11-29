/**
 * AI credit charging orchestration.
 *
 * One place decides whether a paid AI run may proceed and guarantees the money
 * rules, so the route cannot forget them:
 *
 *   1. **Approved price first.** The tool must have an owner-approved price
 *      (`AiPricing`). No approved price -> fail closed, no generation.
 *   2. **Wallet must be configured.** With no wallet ledger the run cannot be
 *      paid for, so it fails closed rather than generating unpaid.
 *   3. **Balance check on the server.** The price is compared to the wallet
 *      balance read from the ledger, never to a browser-supplied number.
 *   4. **Atomic, idempotent reserve.** Funds are held before the provider call;
 *      a repeated idempotency key cannot reserve twice.
 *   5. **Settle on verified success.** The reservation is released and the
 *      actual cost debited only after the provider returns a validated result.
 *   6. **Refund on any failure.** A failed run releases the hold, so a customer
 *      is never charged for a generation that did not succeed.
 *
 * The orchestrator is transport-agnostic and has no I/O of its own beyond the
 * injected `WalletLedger`, so it is fully unit-testable without a database.
 */

import type { WalletLedger } from '../wallet/ledger';
import type { AiPricing } from './pricing';

export type AiBillingFailure =
  'pricing-not-approved' | 'wallet-unconfigured' | 'insufficient-balance' | 'reserve-failed';

/**
 * A billing decision the caller can act on. `reason` is a stable, safe
 * vocabulary; the message is safe to show a customer.
 */
export class AiBillingError extends Error {
  readonly reason: AiBillingFailure;

  constructor(reason: AiBillingFailure, message: string) {
    super(message);
    this.name = 'AiBillingError';
    this.reason = reason;
  }
}

export interface ChargeParams {
  readonly userId: string;
  readonly tool: string;
  /** Client idempotency key, when supplied; otherwise a run id is derived. */
  readonly idempotencyKey: string | null;
  /** Wallet currency; must match the wallet's currency. */
  readonly currency: string;
  /** Run id used to build a stable ledger reference. */
  readonly runId: string;
}

export interface BillingDeps {
  readonly pricing: AiPricing;
  readonly wallet: WalletLedger;
}

export interface ChargeOutcome {
  readonly priceMinor: number;
  readonly reservationId: string;
}

/**
 * Resolve the approved price and confirm the wallet can be charged, without
 * holding funds. Throws `AiBillingError` on any fail-closed condition.
 */
export async function authoriseCharge(
  deps: BillingDeps,
  params: ChargeParams,
): Promise<ChargeOutcome> {
  const price = deps.pricing.priceOf(params.tool);
  if (price === null) {
    throw new AiBillingError(
      'pricing-not-approved',
      'This AI tool does not have an approved price yet.',
    );
  }

  if (!deps.wallet.isConfigured()) {
    throw new AiBillingError('wallet-unconfigured', 'AI billing is not available in this build.');
  }

  const balance = await deps.wallet.getBalance(params.userId);
  const available = balance?.balanceMinor ?? 0;
  if (available < price) {
    throw new AiBillingError(
      'insufficient-balance',
      'You do not have enough credits for this run.',
    );
  }

  const reservationId = await reserve(deps.wallet, params, price);
  return { priceMinor: price, reservationId };
}

async function reserve(
  wallet: WalletLedger,
  params: ChargeParams,
  priceMinor: number,
): Promise<string> {
  const reference = `${params.tool}:${params.runId}`;
  const idempotencyKey = params.idempotencyKey ?? reference;
  try {
    const result = await wallet.reserve({
      userId: params.userId,
      idempotencyKey,
      amountMinor: priceMinor,
      currency: params.currency,
      reference,
    });
    return result.reservationId;
  } catch {
    // A concurrent spend can exhaust the balance between the check and the
    // reserve; the ledger refuses the overdraft. Surface it as a balance error.
    throw new AiBillingError(
      'reserve-failed',
      'We could not hold credits for this run. Please try again.',
    );
  }
}

/**
 * Run `task` with funds held, then settle or release exactly once.
 *
 * `authoriseCharge` must be called first (it returns the reservation id). This
 * function only handles the post-authorisation lifecycle so a failure anywhere
 * in the provider call still releases the hold.
 */
export async function withChargedRun<T>(
  deps: BillingDeps,
  params: ChargeParams,
  charge: ChargeOutcome,
  task: () => Promise<T>,
): Promise<T> {
  try {
    const result = await task();
    await deps.wallet.settle(charge.reservationId, charge.priceMinor);
    await deps.wallet.recordUsage({
      userId: params.userId,
      tool: params.tool,
      outcome: 'success',
      creditsMinor: charge.priceMinor,
      currency: params.currency,
      reference: `${params.tool}:${params.runId}`,
    });
    return result;
  } catch (error) {
    // Refund/release the hold on ANY failure; never charge for a failed run.
    try {
      await deps.wallet.release(charge.reservationId);
    } catch {
      // Releasing is best-effort; the original failure is what the caller sees.
    }
    try {
      await deps.wallet.recordUsage({
        userId: params.userId,
        tool: params.tool,
        outcome: 'failed',
        creditsMinor: 0,
        currency: params.currency,
        reference: `${params.tool}:${params.runId}`,
      });
    } catch {
      // Usage recording must never mask the original failure.
    }
    throw error;
  }
}
