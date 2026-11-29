/**
 * Payment provider registry.
 *
 * Resolves the active `PaymentProvider` from environment, or `null` when none is
 * configured so every payment route fails closed. Both `sk_test_` and `sk_live_`
 * keys are accepted so the owner can enable live payments by setting the key;
 * the adapter reports the mode honestly. A live key alone never settles money:
 * the payment ledger stays unconfigured (fail-closed) until the wallet/payment
 * migration is applied and a service-role DB client is wired.
 */

import type { Bindings } from '../config/env';
import type { PaymentProvider } from './provider';
import { createPaystackProvider } from './paystack';

export function resolvePaymentProvider(bindings: Bindings): PaymentProvider | null {
  const key = bindings.PAYSTACK_SECRET_KEY?.trim();
  if (key && (key.startsWith('sk_test_') || key.startsWith('sk_live_'))) {
    return createPaystackProvider({
      secretKey: key,
      ...(bindings.PAYSTACK_BASE_URL ? { baseUrl: bindings.PAYSTACK_BASE_URL } : {}),
    });
  }
  return null;
}
