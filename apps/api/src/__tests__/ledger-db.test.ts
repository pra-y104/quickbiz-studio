import { describe, expect, it } from 'vitest';
import type { SupabaseDb } from '../db/client';
import { DbWalletLedger } from '../wallet/ledger-db';
import { DbPaymentLedger } from '../payments/ledger-db';

/** Records calls and returns queued results; enough to assert the mapping. */
class FakeDb implements SupabaseDb {
  readonly id = 'fake';
  configured: boolean;
  rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  selectCalls: { table: string; params: URLSearchParams }[] = [];
  rpcResult: unknown = null;
  selectResult: unknown[] = [];
  failWith: Error | null = null;

  constructor(configured = true) {
    this.configured = configured;
  }

  isConfigured(): boolean {
    return this.configured;
  }

  async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (this.failWith) throw this.failWith;
    this.rpcCalls.push({ fn, args });
    return this.rpcResult as T;
  }

  async select<T>(table: string, params: URLSearchParams): Promise<T[]> {
    if (this.failWith) throw this.failWith;
    this.selectCalls.push({ table, params });
    return this.selectResult as T[];
  }

  insert<T>(_t: string, _r: Record<string, unknown>): Promise<T[]> {
    throw new Error('not used');
  }
  update<T>(_t: string, _i: string, _p: Record<string, unknown>): Promise<T[]> {
    throw new Error('not used');
  }
  remove(_t: string, _i: string): Promise<void> {
    throw new Error('not used');
  }
}

describe('DbWalletLedger', () => {
  it('reports configured only when the DB is configured', () => {
    expect(new DbWalletLedger(new FakeDb(true)).isConfigured()).toBe(true);
    expect(new DbWalletLedger(new FakeDb(false)).isConfigured()).toBe(false);
  });

  it('reads balance via wallet row + wallet_balance_minor', async () => {
    const db = new FakeDb();
    db.selectResult = [{ id: 'w1', currency: 'USD' }];
    db.rpcResult = 250;
    const ledger = new DbWalletLedger(db);

    await expect(ledger.getBalance('u1')).resolves.toEqual({ balanceMinor: 250, currency: 'USD' });
    expect(db.selectCalls[0]!.params.get('user_id')).toBe('eq.u1');
    expect(db.rpcCalls[0]!.fn).toBe('wallet_balance_minor');
  });

  it('returns null balance when the user has no wallet', async () => {
    const db = new FakeDb();
    db.selectResult = [];
    await expect(new DbWalletLedger(db).getBalance('u1')).resolves.toBeNull();
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('reserves with an idempotent key and settles/releases by reservation id', async () => {
    const db = new FakeDb();
    const ledger = new DbWalletLedger(db);

    const res = await ledger.reserve({
      userId: 'u1',
      idempotencyKey: 'run-1',
      amountMinor: 2,
      currency: 'USD',
      reference: 'ai-writer:req-1',
    });
    expect(res.reservationId).toBe('run-1');
    expect(db.rpcCalls[0]!.fn).toBe('wallet_reserve');

    await ledger.settle('run-1', 2);
    expect(db.rpcCalls[1]!.fn).toBe('wallet_settle_reservation');
    expect(db.rpcCalls[1]!.args).toMatchObject({
      p_reservation_id: 'run-1',
      p_actual_cost_minor: 2,
    });

    await ledger.release('run-1');
    expect(db.rpcCalls[2]!.fn).toBe('wallet_release_reservation');
  });

  it('records usage via ai_usage_record', async () => {
    const db = new FakeDb();
    await new DbWalletLedger(db).recordUsage({
      userId: 'u1',
      tool: 'ai-writer',
      outcome: 'success',
      creditsMinor: 2,
      currency: 'USD',
      reference: 'ai-writer:req-1',
    });
    expect(db.rpcCalls[0]!.fn).toBe('ai_usage_record');
    expect(db.rpcCalls[0]!.args).toMatchObject({ p_tool: 'ai-writer', p_outcome: 'success' });
  });
});

describe('DbPaymentLedger', () => {
  const event = {
    provider: 'paystack',
    providerEventId: 'evt_1',
    type: 'charge.success',
    reference: 'qb_1',
    status: 'success',
    payload: { a: 1 },
  };

  it('records an event and reports duplicate when store returns false', async () => {
    const db = new FakeDb();
    db.rpcResult = true;
    const ledger = new DbPaymentLedger(db);
    await expect(ledger.recordEvent(event)).resolves.toEqual({ duplicate: false });

    db.rpcResult = false;
    await expect(ledger.recordEvent(event)).resolves.toEqual({ duplicate: true });
    expect(db.rpcCalls[0]!.fn).toBe('payment_store_event');
  });

  it('settles, fails and refunds via the matching functions', async () => {
    const db = new FakeDb();
    const ledger = new DbPaymentLedger(db);
    await ledger.settle('qb_1');
    await ledger.fail('qb_1');
    await ledger.recordRefund({ reference: 'qb_1', refundReference: 'r1', amountMinor: 100 });
    expect(db.rpcCalls.map((c) => c.fn)).toEqual([
      'payment_settle',
      'payment_fail',
      'payment_refund',
    ]);
    expect(db.rpcCalls[2]!.args).toMatchObject({ p_refund_amount_minor: 100 });
  });

  it('reads a payment and maps snake_case to camelCase', async () => {
    const db = new FakeDb();
    db.selectResult = [
      { reference: 'qb_1', user_id: 'u1', status: 'success', amount_minor: 500, currency: 'NGN' },
    ];
    await expect(new DbPaymentLedger(db).getPayment('qb_1')).resolves.toEqual({
      reference: 'qb_1',
      userId: 'u1',
      status: 'success',
      amountMinor: 500,
      currency: 'NGN',
    });
  });
});
