/**
 * Referral programme.
 *
 * Authenticated and scoped to the verified user id. A customer can read their
 * own code and attributions, set their code once, and attribute themselves to a
 * code (self-referral and duplicates are rejected in the database). Rewards are
 * credited by the service role only (migration 0007 `referral_reward`).
 *
 * Fails closed (503) when the database is not configured — no invented data.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createSupabaseDb } from '../db/client';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../lib/errors';
import { parseOrThrow } from '../lib/validate';
import { ok } from '../lib/response';
import type { AppContext } from '../types/context';

export const referralRoutes = new Hono<AppContext>();

referralRoutes.use('*', requireAuth);

function db(c: Context<AppContext>) {
  const client = createSupabaseDb(c.env);
  if (!client.isConfigured()) {
    throw AppError.unavailable('Referrals are not available in this build.');
  }
  return client;
}

interface CodeRow {
  readonly code: string;
}
interface AttributionRow {
  readonly id: string;
  readonly referrer_id: string;
  readonly referee_id: string;
  readonly status: string;
  readonly reward_minor: number;
  readonly created_at: string;
  readonly rewarded_at: string | null;
}

referralRoutes.get('/', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);

  const codes = await client.select<CodeRow>(
    'referral_codes',
    new URLSearchParams({ user_id: `eq.${auth.userId}`, select: 'code' }),
  );
  const attrs = await client.select<AttributionRow>(
    'referral_attributions',
    new URLSearchParams({
      referrer_id: `eq.${auth.userId}`,
      select: 'id,referrer_id,referee_id,status,reward_minor,created_at,rewarded_at',
      order: 'created_at.desc',
    }),
  );

  return ok(c, {
    available: true as const,
    code: codes[0]?.code ?? null,
    attributions: attrs.map((a) => ({
      id: a.id,
      refereeId: a.referee_id,
      status: a.status,
      rewardMinor: Number(a.reward_minor),
      createdAt: a.created_at,
      rewardedAt: a.rewarded_at,
    })),
  });
});

const codeSchema = z.object({ code: z.string().regex(/^[A-Za-z0-9]{4,24}$/) }).strict();

referralRoutes.post('/code', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);
  const body = parseOrThrow(codeSchema, await c.req.json().catch(() => null));

  try {
    await client.rpc('referral_set_code', { p_user_id: auth.userId, p_code: body.code });
  } catch (error) {
    if (error instanceof Error && /already set/i.test(error.message)) {
      throw AppError.conflict('You already have a referral code.');
    }
    throw error;
  }
  return ok(c, { code: body.code }, 201);
});

const attributeSchema = z.object({ code: z.string().regex(/^[A-Za-z0-9]{4,24}$/) }).strict();

referralRoutes.post('/attribute', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);
  const body = parseOrThrow(attributeSchema, await c.req.json().catch(() => null));

  let id: string;
  try {
    id = (await client.rpc<string>('referral_attribute', {
      p_referee_id: auth.userId,
      p_code: body.code,
    })) as string;
  } catch (error) {
    if (error instanceof Error && /already attributed/i.test(error.message)) {
      throw AppError.conflict('You have already been attributed to a referrer.');
    }
    if (error instanceof Error && /self-referral/i.test(error.message)) {
      throw AppError.badRequest('You cannot refer yourself.');
    }
    throw error;
  }
  return ok(c, { attributionId: id }, 201);
});
