import { Hono } from 'hono';
import { z } from 'zod';
import {
  AI_TOOL_SLUGS,
  APP_NAME,
  APP_TAGLINE,
  CREATIVE_TEMPLATE_CATEGORIES,
  CREATIVE_TEMPLATES,
  listPublishedTemplates,
  templatePack,
  templateStatus,
  templateTier,
  TOOL_CATALOGUE,
} from '@quickbiz/shared';
import { buildAdapterRegistry } from '../ai/adapters';
import { describeAiAvailability } from '../ai/registry';
import { buildMediaAdapterRegistry } from '../ai/media/adapters';
import { describeMediaAvailability, resolveMediaPricing } from '../ai/media';
import { createSupabaseDb } from '../db/client';
import { createNotificationService } from '../email/notify';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { AppError } from '../lib/errors';
import { parseOrThrow } from '../lib/validate';
import { ok } from '../lib/response';
import type { AppContext } from '../types/context';

/**
 * Admin API.
 *
 * Every route requires a verified access token (`requireAuth`) **and** an admin
 * allow-list match (`requireAdmin`). Authorization is enforced here on the
 * server; the frontend route guard is a convenience, never the boundary.
 *
 * Data honesty: this build has no database client wired and the payment ledger
 * is unconfigured, so user, wallet, payment, referral and audit data genuinely
 * do not exist yet. Those sections return `{ available: false, reason }` rather
 * than invented records. Only real, already-computed data (platform meta, the
 * tool catalogue, AI provider status and non-secret settings) is reported as
 * available.
 */
export const adminRoutes = new Hono<AppContext>();

adminRoutes.use('*', requireAuth);
adminRoutes.use('*', requireAdmin);

/** Standard "not yet available" payload for sections without a data source. */
function unavailable(section: string, reason: string) {
  return { section, available: false as const, reason };
}

/** Admin identity, derived from the verified token only. */
adminRoutes.get('/me', (c) => {
  const auth = c.get('auth');
  if (!auth) return ok(c, unavailable('me', 'Not signed in.'));
  return ok(c, {
    userId: auth.userId,
    email: auth.email,
    sessionId: auth.sessionId,
    expiresAt: new Date(auth.expiresAt * 1000).toISOString(),
  });
});

/**
 * Platform overview. Aggregates only real, already-available facts: build meta,
 * the tool catalogue counts and AI availability. No fabricated metrics.
 */
adminRoutes.get('/', (c) => {
  const config = c.get('config');
  const { registry } = buildAdapterRegistry(c.env, config);
  const availability = describeAiAvailability(config, registry);
  const aiTools = TOOL_CATALOGUE.filter((tool) => tool.kind === 'ai');
  const utilityTools = TOOL_CATALOGUE.filter((tool) => tool.kind === 'utility');

  return ok(c, {
    platform: {
      name: APP_NAME,
      tagline: APP_TAGLINE,
      apiVersion: 'v1',
      version: config.appVersion,
      environment: config.environment,
    },
    tools: {
      total: TOOL_CATALOGUE.length,
      live: TOOL_CATALOGUE.filter((tool) => tool.status === 'live').length,
      ai: aiTools.length,
      utility: utilityTools.length,
    },
    ai: {
      configured: availability.configured,
      reason: availability.reason,
      configuredProviders: registry.configured().length,
    },
    // Sections backed by a real data source in this build.
    sections: {
      overview: { available: true },
      tools: { available: true },
      aiProviders: { available: true },
      settings: { available: true },
      templates: { available: true },
      media: { available: true },
      email: { available: true },
      // Sections that need a database/service-role that is not wired yet.
      users: unavailable(
        'users',
        'User management needs a database connection that is not configured in this build.',
      ),
      wallets: unavailable(
        'wallets',
        'Wallet monitoring needs the wallet migration and a database connection.',
      ),
      payments: unavailable(
        'payments',
        'Payment records need the payment ledger and database, which are not configured.',
      ),
      referrals: unavailable('referrals', 'Referral tracking is not implemented yet.'),
      auditLogs: unavailable('audit-logs', 'Audit logging is not implemented yet.'),
    },
  });
});

/** Real AI provider status (same source of truth as the public /ai/status). */
adminRoutes.get('/ai-status', (c) => {
  const config = c.get('config');
  const { registry } = buildAdapterRegistry(c.env, config);
  const availability = describeAiAvailability(config, registry);
  const tools = AI_TOOL_SLUGS.map((slug) => {
    const entry = TOOL_CATALOGUE.find((tool) => tool.slug === slug);
    return {
      slug,
      name: entry?.name ?? slug,
      status: entry?.status ?? 'planned',
      creditCost: entry?.creditCost ?? null,
    };
  });

  return ok(c, {
    available: true as const,
    configured: availability.configured,
    reason: availability.reason,
    requestedProvider: availability.requestedProvider,
    model: availability.model,
    providers: registry.configured().map((provider) => ({
      id: provider.id,
      label: provider.label,
      model: provider.defaultModel,
    })),
    tools,
  });
});

/** Real tool catalogue. */
adminRoutes.get('/tools', (c) => {
  return ok(c, {
    available: true as const,
    total: TOOL_CATALOGUE.length,
    tools: TOOL_CATALOGUE.map((tool) => ({
      slug: tool.slug,
      name: tool.name,
      summary: tool.summary,
      category: tool.category,
      kind: tool.kind,
      status: tool.status,
      requiresAuth: tool.requiresAuth,
      creditCost: tool.creditCost,
    })),
  });
});

/**
 * Non-secret platform settings (read-only). No keys, secrets or connection
 * strings are ever returned. Editing settings is not available in this build.
 */
adminRoutes.get('/settings', (c) => {
  const config = c.get('config');
  return ok(c, {
    available: true as const,
    editable: false as const,
    note: 'Read-only view. Changing platform settings requires a deployment change.',
    values: {
      environment: config.environment,
      appVersion: config.appVersion,
      aiRequireVerifiedEmail: config.ai.requireVerifiedEmail,
      rateLimitEnabled: config.rateLimit.enabled,
      rateLimitWindowSeconds: config.rateLimit.windowSeconds,
      rateLimitMaxRequests: config.rateLimit.maxRequests,
      corsAllowedOrigins: config.allowedOrigins.length,
    },
  });
});

/**
 * Template manager. Real data from the shared creative template catalogue —
 * no database required. Read-only in this build: templates are versioned in
 * code, so editing them is a reviewed deployment change, not a live mutation.
 */
adminRoutes.get('/templates', (c) => {
  const published = listPublishedTemplates();
  const packs = [...new Set(CREATIVE_TEMPLATES.map(templatePack))].sort();
  return ok(c, {
    available: true as const,
    editable: false as const,
    note: 'Templates are versioned in code. Publishing a change is a reviewed deployment.',
    total: CREATIVE_TEMPLATES.length,
    published: published.length,
    retired: CREATIVE_TEMPLATES.length - published.length,
    categories: CREATIVE_TEMPLATE_CATEGORIES,
    packs,
    templates: CREATIVE_TEMPLATES.map((template) => ({
      id: template.id,
      name: template.name,
      category: template.category,
      presetId: template.presetId,
      pack: templatePack(template),
      tier: templateTier(template),
      status: templateStatus(template),
      description: template.description,
    })),
  });
});

/** Real AI image/video generation status (same source as /ai/image|video/status). */
adminRoutes.get('/media-status', (c) => {
  const { registry } = buildMediaAdapterRegistry(c.env);
  const availability = describeMediaAvailability(registry);
  const pricing = resolveMediaPricing(c.env);
  return ok(c, {
    available: true as const,
    configured: availability.configured,
    reason: availability.reason,
    creditPrices: {
      image: pricing.priceOf('image'),
      video: pricing.priceOf('video'),
    },
    providers: availability.providers,
  });
});

/** Email/notification configuration status. Never returns the key or sender. */
adminRoutes.get('/email-status', (c) => {
  const notifications = createNotificationService(c.env);
  return ok(c, {
    available: true as const,
    configured: notifications.isConfigured(),
    note: notifications.isConfigured()
      ? 'A transactional email provider is configured.'
      : 'No email provider is configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL (verified domain).',
  });
});

// --- Sections without a data source yet: honest "not yet available" states. ---

adminRoutes.get('/users', (c) =>
  ok(
    c,
    unavailable(
      'users',
      'User management needs a database connection that is not configured in this build.',
    ),
  ),
);

adminRoutes.get('/wallets', (c) => {
  const db = createSupabaseDb(c.env);
  return ok(c, {
    section: 'wallets',
    available: db.isConfigured(),
    reason: db.isConfigured()
      ? null
      : 'Wallet monitoring needs the service-role database connection.',
  });
});

const adjustSchema = z
  .object({
    userId: z.string().uuid(),
    amountMinor: z
      .number()
      .int()
      .refine((n) => n !== 0, 'amount must be non-zero'),
    currency: z.string().regex(/^[A-Z]{3}$/),
    reason: z.string().min(1).max(500),
  })
  .strict();

/**
 * Audited admin wallet adjustment. Server-authorized (requireAdmin), validated,
 * and recorded in the audit log inside the same database transaction. Fails
 * closed when the database is not configured.
 */
adminRoutes.post('/wallet/adjust', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const db = createSupabaseDb(c.env);
  if (!db.isConfigured()) {
    throw AppError.unavailable(
      'Wallet adjustments are not available until the database is configured.',
    );
  }

  const body = parseOrThrow(adjustSchema, await c.req.json().catch(() => null));
  await db.rpc('wallet_adjust_admin', {
    p_user_id: body.userId,
    p_amount_minor: body.amountMinor,
    p_currency: body.currency,
    p_reason: body.reason,
    p_actor_id: auth.userId,
  });

  return ok(c, {
    adjusted: true,
    userId: body.userId,
    amountMinor: body.amountMinor,
    currency: body.currency,
  });
});

adminRoutes.get('/payments', (c) =>
  ok(
    c,
    unavailable(
      'payments',
      'Payment records need the payment ledger and database, which are not configured.',
    ),
  ),
);

adminRoutes.get('/referrals', (c) =>
  ok(c, unavailable('referrals', 'Referral tracking is not implemented yet.')),
);

adminRoutes.get('/audit-logs', (c) =>
  ok(c, unavailable('audit-logs', 'Audit logging is not implemented yet.')),
);
