import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { buildMediaAdapterRegistry } from '../ai/media/adapters';
import {
  describeMediaAvailability,
  describeMediaFailure,
  executeMediaGeneration,
  resolveMediaPricing,
  type AiMediaKind,
  type AiMediaPricing,
} from '../ai/media';
import {
  AiBillingError,
  authoriseCharge,
  withChargedRun,
  type BillingDeps,
  type ChargeOutcome,
  type ChargeParams,
} from '../ai/billing';
import type { AiPricing } from '../ai/pricing';
import { resolveWalletLedger } from '../wallet/resolve';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../lib/errors';
import { IDEMPOTENCY_HEADER, idempotencyCache, readIdempotencyKey } from '../lib/idempotency';
import { logger } from '../lib/logger';
import { parseOrThrow } from '../lib/validate';
import { ok } from '../lib/response';
import type { AppContext } from '../types/context';

/**
 * AI image/video generation routes.
 *
 * Deliberately separate from the text `/ai/run` path and the eight `ai` tools:
 * media has a different input, a different output (binary), a different cost
 * profile and different abuse cases. Nothing here changes the text tool
 * catalogue.
 *
 * Security posture mirrors `/ai/run`:
 *   * authenticated only; identity comes from the verified token;
 *   * verified email when required (fail closed);
 *   * validated before any provider is considered;
 *   * idempotent via `Idempotency-Key`;
 *   * fail closed (503) when no media adapter is configured;
 *   * fail closed (503) when no owner-approved media price exists, so an unpaid
 *     generation can never happen;
 *   * charged exactly once on success and refunded on any failure.
 */
export const mediaRoutes = new Hono<AppContext>();

/** Wallet currency credits are denominated in (matches the wallet migration). */
export const MEDIA_CREDIT_CURRENCY = 'USD';

/** Map a billing decision onto a transport-level error (same as text AI). */
function mapBillingError(error: AiBillingError): AppError {
  switch (error.reason) {
    case 'pricing-not-approved':
      return AppError.unavailable('AI media generation is not available in this build.');
    case 'wallet-unconfigured':
      return AppError.unavailable('AI media generation is not available in this build.');
    case 'insufficient-balance':
      return AppError.paymentRequired('You do not have enough credits for this run.');
    case 'reserve-failed':
      return AppError.conflict('We could not hold credits for this run. Please try again.');
    default:
      return AppError.unavailable('AI media generation is not available in this build.');
  }
}

/**
 * Adapt the media pricing table to the `AiPricing` shape the billing
 * orchestrator expects, keyed by the media kind string (`image` / `video`).
 */
function asBillingPricing(pricing: AiMediaPricing): AiPricing {
  return {
    prices: pricing.prices,
    priceOf: (slug: string) => pricing.priceOf(slug as AiMediaKind),
    isApproved: (slug: string) => pricing.isApproved(slug as AiMediaKind),
  };
}

/** Status probe for one media kind. */
function mediaStatus(c: Context<AppContext>, kind: AiMediaKind) {
  const { registry } = buildMediaAdapterRegistry(c.env);
  const availability = describeMediaAvailability(registry);
  const pricing = resolveMediaPricing(c.env);
  const providers = registry.configuredFor(kind);
  return ok(c, {
    kind,
    configured: availability.configured && providers.length > 0,
    reason:
      providers.length === 0 && availability.configured
        ? 'provider-not-configured'
        : availability.reason,
    creditCost: pricing.priceOf(kind),
    providers: providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      model: provider.defaultModel,
    })),
  });
}

mediaRoutes.get('/image/status', (c) => mediaStatus(c, 'image'));
mediaRoutes.get('/video/status', (c) => mediaStatus(c, 'video'));

const generateBodySchema = z
  .object({
    prompt: z.string().trim().min(1, 'A prompt is required.').max(4000),
    width: z.number().int().min(64).max(4096).optional(),
    height: z.number().int().min(64).max(4096).optional(),
    durationSeconds: z.number().int().min(1).max(120).optional(),
  })
  .strict();

/** Shared generation handler for both kinds. */
async function handleGenerate(c: Context<AppContext>, kind: AiMediaKind) {
  // 1. Authenticate; an anonymous caller learns nothing.
  await requireAuth(c, async () => undefined);
  const identity = c.get('auth');
  if (!identity) throw AppError.unauthorized();

  // 2. Verified email, fail closed when the claim is absent.
  const config = c.get('config');
  if (config.ai.requireVerifiedEmail && identity.emailVerified !== true) {
    logger.warn('media.email-unverified', {
      requestId: c.get('requestId'),
      userId: identity.userId,
      kind,
    });
    throw AppError.forbidden('Confirm your email address to use AI tools.');
  }

  const requestId = c.get('requestId');
  const idempotencyKey = readIdempotencyKey(c.req.header(IDEMPOTENCY_HEADER));

  if (idempotencyKey) {
    const cached = idempotencyCache.get(identity.userId, idempotencyKey);
    if (cached) {
      c.header('Idempotent-Replay', 'true');
      return c.json(cached.body as object, cached.status as 200);
    }
  }

  // 3. Validate before touching a provider.
  const body = parseOrThrow(generateBodySchema, await c.req.json().catch(() => null));

  const { registry } = buildMediaAdapterRegistry(c.env);
  const providers = registry.configuredFor(kind);
  if (providers.length === 0) {
    logger.info('media.unavailable', { requestId, kind, userId: identity.userId });
    throw AppError.unavailable('AI media generation is not available in this build.');
  }

  // 4. Billing: approved price, configured wallet, server-side balance check and
  //    an atomic hold before the provider call. Any fail-closed condition stops
  //    the run before generation, so an unpaid generation cannot happen.
  const billingDeps: BillingDeps = {
    pricing: asBillingPricing(resolveMediaPricing(c.env)),
    wallet: resolveWalletLedger(c.env),
  };
  const chargeParams: ChargeParams = {
    userId: identity.userId,
    tool: kind,
    idempotencyKey,
    currency: MEDIA_CREDIT_CURRENCY,
    runId: requestId,
  };

  let charge: ChargeOutcome;
  try {
    charge = await authoriseCharge(billingDeps, chargeParams);
  } catch (error) {
    if (error instanceof AiBillingError) {
      logger.warn('media.billing.declined', {
        requestId,
        kind,
        userId: identity.userId,
        reason: error.reason,
      });
      throw mapBillingError(error);
    }
    throw error;
  }

  const startedAt = Date.now();

  try {
    const result = await withChargedRun(billingDeps, chargeParams, charge, () =>
      executeMediaGeneration({
        provider: providers[0]!,
        request: {
          kind,
          prompt: body.prompt,
          ...(body.width === undefined ? {} : { width: body.width }),
          ...(body.height === undefined ? {} : { height: body.height }),
          ...(body.durationSeconds === undefined ? {} : { durationSeconds: body.durationSeconds }),
        },
        signal: c.req.raw.signal,
      }),
    );

    // Return base64 bytes plus honest metadata; never a placeholder.
    const payload = {
      kind,
      mimeType: result.mimeType,
      width: result.width,
      height: result.height,
      durationSeconds: result.durationSeconds,
      bytesBase64: Buffer.from(result.bytes).toString('base64'),
      metadata: {
        providerId: result.providerId,
        model: result.model,
        requestedBy: identity.userId,
      },
    };

    if (idempotencyKey) {
      idempotencyCache.put(identity.userId, idempotencyKey, { status: 200, body: payload });
    }

    logger.info('media.run.succeeded', {
      requestId,
      kind,
      providerId: result.providerId,
      latencyMs: Date.now() - startedAt,
      bytes: result.bytes.length,
    });

    if (idempotencyKey) c.header('Idempotent-Replay', 'false');
    return ok(c, payload);
  } catch (error) {
    const failure = describeMediaFailure(error);
    logger.warn('media.run.failed', {
      requestId,
      kind,
      latencyMs: Date.now() - startedAt,
      reason: failure?.reason ?? 'internal',
    });

    if (!failure) throw AppError.internal();
    if (failure.kind === 'unavailable') {
      throw AppError.unavailable('AI media generation is not available right now.');
    }
    if (failure.reason === 'rate-limited') {
      throw AppError.rateLimited(undefined, failure.retryAfterSeconds ?? 60);
    }
    throw AppError.provider('The AI media service could not complete that request.');
  }
}

mediaRoutes.post('/image/generate', (c) => handleGenerate(c, 'image'));
mediaRoutes.post('/video/generate', (c) => handleGenerate(c, 'video'));
