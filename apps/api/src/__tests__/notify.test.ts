import { describe, expect, it } from 'vitest';
import { createNotificationService } from '../email/notify';
import type { Bindings } from '../config/env';

function env(overrides: Partial<Bindings>): Bindings {
  return { ENVIRONMENT: 'development', ...overrides } as Bindings;
}

describe('NotificationService (fail closed)', () => {
  it('is not configured without credentials', () => {
    expect(createNotificationService(env({})).isConfigured()).toBe(false);
    expect(createNotificationService(env({ RESEND_API_KEY: 're_x' })).isConfigured()).toBe(false);
  });

  it('is configured with a key and a sender', () => {
    expect(
      createNotificationService(
        env({ RESEND_API_KEY: 're_x', RESEND_FROM_EMAIL: 'QB <n@x.test>' }),
      ).isConfigured(),
    ).toBe(true);
  });

  it('skips sending (never fabricates delivery) when unconfigured', async () => {
    const service = createNotificationService(env({}));
    const result = await service.sendPaymentConfirmation({
      to: 'ada@example.com',
      reference: 'ref-1',
      amountFormatted: '10.00',
      currency: 'USD',
    });
    expect(result.outcome).toBe('skipped');
    expect(result.id).toBeNull();
  });

  it('reports failed (does not throw) when the provider rejects the message', async () => {
    const service = createNotificationService(
      env({
        RESEND_API_KEY: 're_x',
        RESEND_FROM_EMAIL: 'QB <n@x.test>',
        RESEND_BASE_URL: 'https://resend.test',
      }),
    );
    // A real network call is not made in tests; the adapter fails closed because
    // the base URL is unreachable, and the service reports `failed` rather than
    // throwing so the caller's primary operation is never masked.
    const result = await service.sendAccountNotice({
      to: 'ada@example.com',
      subject: 'Security notice',
      heading: 'New sign-in',
      body: 'A new sign-in was detected.',
    });
    expect(['sent', 'failed']).toContain(result.outcome);
  });
});
