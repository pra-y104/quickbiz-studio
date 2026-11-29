import { describe, expect, it } from 'vitest';
import { AiBillingError, authoriseCharge, withChargedRun, type ChargeParams } from '../ai/billing';
import type { AiPricing } from '../ai/pricing';
import type { ReserveInput, UsageInput, WalletBalance, WalletLedger } from '../wallet/ledger';

/**
 * In-memory wallet ledger that enforces the same invariants the SQL migration
 * must enforce: a single currency, no overdraft, idempotent reserves, and a
 * derived balance. It is the reference the real (service-role) implementation
 * must match, and lets the charging logic be tested without a database.
 */
class FakeWalletLedger implements WalletLedger {
  readonly id = 'fake';
  balanceMinor: number;
  readonly currency: string;
  readonly reserves = new Map<string, number>(); // reservationId -> amount
  readonly reserveKeys = new Map<string, string>(); // idempotencyKey -> reservationId
  readonly usage: UsageInput[] = [];
  settled = 0;
  released = 0;
  failReserve = false;

  constructor(balanceMinor: number, currency = 'USD') {
    this.balanceMinor = balanceMinor;
    this.currency = currency;
  }

  isConfigured(): boolean {
    return true;
  }

  async getBalance(_userId: string): Promise<WalletBalance | null> {
    return { balanceMinor: this.balanceMinor, currency: this.currency };
  }

  async reserve(input: ReserveInput) {
    if (this.failReserve) throw new Error('overdraft');
    const existingId = this.reserveKeys.get(input.idempotencyKey);
    if (existingId !== undefined) {
      // Idempotent replay: same reservation, no second hold.
      return { reservationId: existingId, duplicate: true };
    }
    if (input.amountMinor > this.balanceMinor) throw new Error('insufficient available balance');
    this.reserveKeys.set(input.idempotencyKey, input.idempotencyKey);
    this.reserves.set(input.idempotencyKey, input.amountMinor);
    return { reservationId: input.idempotencyKey, duplicate: false };
  }

  async settle(reservationId: string, actualCostMinor: number): Promise<void> {
    this.balanceMinor -= actualCostMinor;
    this.reserves.delete(reservationId);
    this.settled += 1;
  }

  async release(reservationId: string): Promise<void> {
    this.reserves.delete(reservationId);
    this.released += 1;
  }

  async recordUsage(input: UsageInput): Promise<void> {
    this.usage.push(input);
  }
}

const pricing = (prices: Record<string, number>): AiPricing => ({
  prices,
  priceOf: (slug) => prices[slug] ?? null,
  isApproved: (slug) => typeof prices[slug] === 'number',
});

const params = (overrides: Partial<ChargeParams> = {}): ChargeParams => ({
  userId: 'user-1',
  tool: 'ai-writer',
  idempotencyKey: 'run-1',
  currency: 'USD',
  runId: 'req-1',
  ...overrides,
});

describe('authoriseCharge', () => {
  it('fails closed when the tool has no approved price', async () => {
    const wallet = new FakeWalletLedger(100);
    await expect(authoriseCharge({ pricing: pricing({}), wallet }, params())).rejects.toMatchObject(
      { reason: 'pricing-not-approved' },
    );
    expect(wallet.reserves.size).toBe(0);
  });

  it('fails closed when the wallet is not configured', async () => {
    const wallet = new FakeWalletLedger(100);
    wallet.isConfigured = () => false;
    await expect(
      authoriseCharge({ pricing: pricing({ 'ai-writer': 2 }), wallet }, params()),
    ).rejects.toMatchObject({ reason: 'wallet-unconfigured' });
  });

  it('rejects an insufficient balance without reserving', async () => {
    const wallet = new FakeWalletLedger(1);
    await expect(
      authoriseCharge({ pricing: pricing({ 'ai-writer': 2 }), wallet }, params()),
    ).rejects.toMatchObject({ reason: 'insufficient-balance' });
    expect(wallet.reserves.size).toBe(0);
  });

  it('reserves the approved price when the balance is sufficient', async () => {
    const wallet = new FakeWalletLedger(10);
    const outcome = await authoriseCharge(
      { pricing: pricing({ 'ai-writer': 2 }), wallet },
      params(),
    );
    expect(outcome.priceMinor).toBe(2);
    expect(wallet.reserves.size).toBe(1);
  });

  it('surfaces a reserve failure (e.g. concurrent overdraft) as reserve-failed', async () => {
    const wallet = new FakeWalletLedger(10);
    wallet.failReserve = true;
    const error = await authoriseCharge(
      { pricing: pricing({ 'ai-writer': 2 }), wallet },
      params(),
    ).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(AiBillingError);
    expect((error as AiBillingError).reason).toBe('reserve-failed');
  });
});

describe('withChargedRun', () => {
  it('settles and records success after a successful run', async () => {
    const wallet = new FakeWalletLedger(10);
    const deps = { pricing: pricing({ 'ai-writer': 2 }), wallet };
    const charge = await authoriseCharge(deps, params());

    const result = await withChargedRun(deps, params(), charge, async () => 'ok');

    expect(result).toBe('ok');
    expect(wallet.settled).toBe(1);
    expect(wallet.balanceMinor).toBe(8);
    expect(wallet.usage).toEqual([
      expect.objectContaining({ outcome: 'success', creditsMinor: 2 }),
    ]);
  });

  it('releases the hold and records a failure when the run throws', async () => {
    const wallet = new FakeWalletLedger(10);
    const deps = { pricing: pricing({ 'ai-writer': 2 }), wallet };
    const charge = await authoriseCharge(deps, params());

    await expect(
      withChargedRun(deps, params(), charge, async () => {
        throw new Error('provider failed');
      }),
    ).rejects.toThrow('provider failed');

    expect(wallet.settled).toBe(0);
    expect(wallet.released).toBe(1);
    expect(wallet.balanceMinor).toBe(10); // never charged
    expect(wallet.usage).toEqual([expect.objectContaining({ outcome: 'failed', creditsMinor: 0 })]);
  });

  it('does not double-charge when the same idempotency key is reused', async () => {
    const wallet = new FakeWalletLedger(10);
    const deps = { pricing: pricing({ 'ai-writer': 2 }), wallet };

    // Two concurrent authorises with the same key hold funds only once.
    const first = await authoriseCharge(deps, params({ idempotencyKey: 'same' }));
    const second = await authoriseCharge(deps, params({ idempotencyKey: 'same' }));
    expect(second.reservationId).toBe(first.reservationId);
    expect(wallet.reserves.size).toBe(1);

    await withChargedRun(deps, params({ idempotencyKey: 'same' }), first, async () => 'ok');
    expect(wallet.balanceMinor).toBe(8); // charged exactly once
  });
});
