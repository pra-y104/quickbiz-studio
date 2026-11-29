import { describe, expect, it } from 'vitest';
import { scrubSentryEvent, scrubValue } from '../monitoring/node-sentry';

describe('node-sentry scrubbing', () => {
  it('redacts sensitive keys at the top level', () => {
    const scrubbed = scrubValue({
      authorization: 'Bearer secret',
      password: 'hunter2',
      api_key: 'sk_live_x',
      access_token: 'abc',
      service_role_key: 'svc',
      dsn: 'https://k@sentry/1',
      card_number: '4111111111111111',
      safe: 'visible',
    }) as Record<string, unknown>;

    expect(scrubbed.authorization).toBe('[redacted]');
    expect(scrubbed.password).toBe('[redacted]');
    expect(scrubbed.api_key).toBe('[redacted]');
    expect(scrubbed.access_token).toBe('[redacted]');
    expect(scrubbed.service_role_key).toBe('[redacted]');
    expect(scrubbed.dsn).toBe('[redacted]');
    expect(scrubbed.card_number).toBe('[redacted]');
    expect(scrubbed.safe).toBe('visible');
  });

  it('redacts nested sensitive keys and leaves arrays intact', () => {
    const scrubbed = scrubValue({
      nested: { token: 'x', keep: 1 },
      list: [{ password: 'p' }, { ok: true }],
    }) as Record<string, unknown>;

    expect((scrubbed.nested as Record<string, unknown>).token).toBe('[redacted]');
    expect((scrubbed.nested as Record<string, unknown>).keep).toBe(1);
    const list = scrubbed.list as Array<Record<string, unknown>>;
    expect(list[0]!.password).toBe('[redacted]');
    expect(list[1]!.ok).toBe(true);
  });

  it('scrubs request headers and drops cookies from a Sentry event', () => {
    const event = scrubSentryEvent({
      request: {
        headers: { Authorization: 'Bearer x', 'content-type': 'application/json' },
        cookies: { session: 'abc' },
        data: { password: 'p', email: 'a@b.com' },
      },
      extra: { token: 't', note: 'ok' },
      user: { id: 'u1', email: 'a@b.com', ip_address: '1.2.3.4' },
    });

    const headers = event.request?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('[redacted]');
    expect(headers['content-type']).toBe('application/json');
    expect(event.request?.cookies).toEqual({});
    const data = event.request?.data as Record<string, unknown>;
    expect(data.password).toBe('[redacted]');
    expect((event.extra as Record<string, unknown>).token).toBe('[redacted]');
    // User is reduced to non-sensitive identifiers only (no IP).
    expect(event.user).toEqual({ id: 'u1', email: 'a@b.com' });
  });
});
