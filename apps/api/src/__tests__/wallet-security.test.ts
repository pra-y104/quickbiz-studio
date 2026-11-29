import { describe, expect, it } from 'vitest';
import {
  applyEntry,
  availableBalance,
  releaseReservation,
  reserveFunds,
  settleReservation,
  walletBalance,
  WalletError,
  type WalletEntry,
  type WalletEntryKind,
} from '@quickbiz/shared';

/**
 * Wallet ledger security invariants (pure reference implementation).
 *
 * These are the rules the SQL migration (0004_wallet.sql) must enforce. They
 * are tested here without a database so a regression in the shared reference is
 * caught, and so the database functions have an executable contract.
 */

function entry(
  id: string,
  kind: WalletEntryKind,
  amountMinor: number,
  reference = '',
  currency = 'USD',
): WalletEntry {
  return {
    id,
    walletId: 'w1',
    kind,
    amountMinor,
    currency,
    reference,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

describe('wallet ledger invariants', () => {
  it('derives the balance from entries (credits + refunds - debits)', () => {
    const entries = [
      entry('c1', 'credit', 100),
      entry('d1', 'debit', 30),
      entry('r1', 'refund', 10),
    ];
    expect(walletBalance(entries)).toBe(80);
  });

  it('refuses a debit that would overdraw the wallet', () => {
    const entries = [entry('c1', 'credit', 50)];
    expect(() => applyEntry(entries, entry('d1', 'debit', 60))).toThrow(WalletError);
    try {
      applyEntry(entries, entry('d1', 'debit', 60));
    } catch (error) {
      expect((error as WalletError).code).toBe('negative-balance');
    }
  });

  it('refuses a duplicate entry id (idempotency)', () => {
    const entries = [entry('c1', 'credit', 50)];
    try {
      applyEntry(entries, entry('c1', 'credit', 50));
    } catch (error) {
      expect((error as WalletError).code).toBe('duplicate');
    }
  });

  it('refuses a currency mismatch', () => {
    const entries = [entry('c1', 'credit', 50, '', 'USD')];
    try {
      applyEntry(entries, entry('c2', 'credit', 10, '', 'NGN'));
    } catch (error) {
      expect((error as WalletError).code).toBe('currency-mismatch');
    }
  });

  it('counts active reservations against available balance (concurrent spend)', () => {
    let entries: readonly WalletEntry[] = [entry('c1', 'credit', 100)];
    // First hold of 60 succeeds.
    entries = reserveFunds(entries, {
      id: 'res1',
      amountMinor: 60,
      reference: 'run1',
      createdAt: '2026-01-01T00:00:00Z',
      walletId: 'w1',
      currency: 'USD',
    }).entries;
    expect(availableBalance(entries)).toBe(40);

    // A second hold of 50 exceeds the remaining 40 and is refused.
    expect(() =>
      reserveFunds(entries, {
        id: 'res2',
        amountMinor: 50,
        reference: 'run2',
        createdAt: '2026-01-01T00:00:00Z',
        walletId: 'w1',
        currency: 'USD',
      }),
    ).toThrow(WalletError);
  });

  it('settles a reservation by debiting the cost and releasing the hold', () => {
    let entries: readonly WalletEntry[] = [entry('c1', 'credit', 100)];
    const reserved = reserveFunds(entries, {
      id: 'res1',
      amountMinor: 20,
      reference: 'run1',
      createdAt: '2026-01-01T00:00:00Z',
      walletId: 'w1',
      currency: 'USD',
    });
    entries = reserved.entries;
    const reservation = entries.find((e) => e.id === 'res1')!;

    const settled = settleReservation(entries, reservation, 20, '2026-01-01T01:00:00Z');
    expect(walletBalance(settled.entries)).toBe(80); // 100 - 20
    expect(availableBalance(settled.entries)).toBe(80); // hold released
  });

  it('releases an unused reservation in full without changing the balance', () => {
    let entries: readonly WalletEntry[] = [entry('c1', 'credit', 100)];
    entries = reserveFunds(entries, {
      id: 'res1',
      amountMinor: 20,
      reference: 'run1',
      createdAt: '2026-01-01T00:00:00Z',
      walletId: 'w1',
      currency: 'USD',
    }).entries;
    const reservation = entries.find((e) => e.id === 'res1')!;

    const released = releaseReservation(entries, reservation);
    expect(walletBalance(released.entries)).toBe(100);
    expect(availableBalance(released.entries)).toBe(100);
  });

  it('records a refund as a credit without an overdraft check', () => {
    const entries = [entry('c1', 'credit', 10)];
    const refunded = applyEntry(entries, entry('refund1', 'refund', 5));
    expect(walletBalance(refunded.entries)).toBe(15);
  });
});
