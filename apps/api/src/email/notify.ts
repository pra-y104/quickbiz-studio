/**
 * Notification service.
 *
 * A thin, fail-closed layer over the email provider. Callers describe *what*
 * happened; this module resolves the active provider and sends, or reports that
 * it skipped because no provider is configured. It never fabricates delivery and
 * never throws for an unconfigured provider — a missing email integration must
 * not break the operation that triggered it (a payment, a security event).
 *
 * Delivery honesty:
 *   * `sent`   — the provider accepted the message and returned (or not) an id;
 *   * `skipped`— no provider configured; nothing was sent;
 *   * `failed` — the provider rejected the message; the caller may log it.
 */

import { resolveEmailProvider } from './registry';
import { buildAccountNotification, buildPaymentNotification } from './templates';
import type { Bindings } from '../config/env';
import type { EmailMessage } from './provider';

export type NotificationOutcome = 'sent' | 'skipped' | 'failed';

export interface NotificationResult {
  readonly outcome: NotificationOutcome;
  readonly providerId: string | null;
  readonly id: string | null;
}

export interface NotificationService {
  /** True only when a provider with a usable credential is configured. */
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<NotificationResult>;
  sendPaymentConfirmation(input: {
    to: string;
    reference: string;
    amountFormatted: string;
    currency: string;
  }): Promise<NotificationResult>;
  sendAccountNotice(input: {
    to: string;
    subject: string;
    heading: string;
    body: string;
  }): Promise<NotificationResult>;
}

export function createNotificationService(bindings: Bindings): NotificationService {
  const provider = resolveEmailProvider(bindings);

  async function send(message: EmailMessage): Promise<NotificationResult> {
    if (!provider || !provider.isConfigured()) {
      return { outcome: 'skipped', providerId: null, id: null };
    }
    try {
      const result = await provider.send(message);
      if (result.status === 'sent') {
        return { outcome: 'sent', providerId: result.providerId, id: result.id };
      }
      return { outcome: 'failed', providerId: result.providerId, id: null };
    } catch {
      // Never mask the caller's primary operation with an email failure.
      return { outcome: 'failed', providerId: provider.id, id: null };
    }
  }

  return {
    isConfigured: () => Boolean(provider?.isConfigured()),
    send,
    sendPaymentConfirmation: (input) => send(buildPaymentNotification(input)),
    sendAccountNotice: (input) => send(buildAccountNotification(input)),
  };
}
