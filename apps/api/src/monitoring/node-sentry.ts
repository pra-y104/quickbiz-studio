/**
 * Node-only Sentry initialisation for the Render/Express-style host.
 *
 * This module is imported **only** by `server-node.ts`, never by the Hono app
 * or any route, so the Cloudflare Workers build (which uses
 * `@cloudflare/workers-types` and has no Node runtime) is unaffected and the
 * `@sentry/node` SDK is never bundled into the Worker.
 *
 * Safety posture:
 *   * The DSN is read exclusively from `SENTRY_DSN`. When it is absent Sentry is
 *     never initialised and nothing is sent.
 *   * `beforeSend` scrubs Authorization headers, cookies, tokens, passwords,
 *     API keys, DSNs and payment/personal fields from the event before it
 *     leaves the process. The scrub is defence-in-depth: the request error
 *     handler already forwards only a curated, redacted context.
 *   * No public test-error endpoint is registered; errors are captured from the
 *     real request path and unhandled exceptions/rejections only.
 */

import * as Sentry from '@sentry/node';

/** Header and field names whose values must never reach Sentry. */
const SENSITIVE_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'passwd',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'apikey',
  'service_role_key',
  'dsn',
  'card_number',
  'cvv',
  'cvc',
  'payment',
  'paystack',
]);

const REDACTED = '[redacted]';

/** Recursively redact sensitive keys from an arbitrary value. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : scrubValue(val, depth + 1);
  }
  return out;
}

/** Scrub a Sentry event, returning a sanitised copy of the same event type. */
export function scrubSentryEvent<T extends Sentry.Event>(event: T): T {
  const request = event.request as
    | { headers?: Record<string, string>; data?: unknown; cookies?: Record<string, string> }
    | undefined;
  const scrubbedRequest = request
    ? {
        ...request,
        ...(request.headers
          ? { headers: scrubValue(request.headers) as Record<string, string> }
          : {}),
        ...(request.cookies ? { cookies: {} } : {}),
        ...(request.data !== undefined ? { data: scrubValue(request.data) } : {}),
      }
    : request;
  return {
    ...event,
    ...(scrubbedRequest ? { request: scrubbedRequest } : {}),
    ...(event.extra ? { extra: scrubValue(event.extra) as Record<string, unknown> } : {}),
    ...(event.user
      ? { user: { id: event.user.id, username: event.user.username, email: event.user.email } }
      : {}),
  } as T;
}

export interface SentryInitResult {
  readonly initialised: boolean;
  readonly reason?: string;
}

/**
 * Initialise Sentry from the environment. Returns whether it was initialised so
 * the caller can log the outcome without ever logging the DSN.
 */
export function initNodeSentry(env: Record<string, string | undefined>): SentryInitResult {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return { initialised: false, reason: 'no-dsn' };

  Sentry.init({
    dsn,
    environment: env.SENTRY_ENVIRONMENT?.trim() || env.ENVIRONMENT?.trim() || 'production',
    release: env.SENTRY_RELEASE?.trim() || env.APP_VERSION?.trim() || undefined,
    // Scrub sensitive data from every captured error before it leaves the
    // process. This build does not emit performance transactions, so no
    // transaction hook is registered (the SDK ignores beforeSendTransaction /
    // ignoreTransactions under traceLifecycle: 'stream').
    beforeSend(event) {
      return scrubSentryEvent(event);
    },
  });

  return { initialised: true };
}

export { Sentry };
