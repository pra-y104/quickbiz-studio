/**
 * Saved projects (AI / design / video).
 *
 * Persistent CRUD scoped to the verified user id. The user id is never read from
 * the body or query, so a customer can only touch their own projects (IDOR
 * protection). All writes go through the service-role client with an explicit
 * `user_id = auth.userId` filter.
 *
 * Fails closed (503) when the database is not configured.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createSupabaseDb } from '../db/client';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../lib/errors';
import { parseOrThrow } from '../lib/validate';
import { ok } from '../lib/response';
import type { AppContext } from '../types/context';

export const projectRoutes = new Hono<AppContext>();

projectRoutes.use('*', requireAuth);

function db(c: Context<AppContext>) {
  const client = createSupabaseDb(c.env);
  if (!client.isConfigured()) {
    throw AppError.unavailable('Saved projects are not available in this build.');
  }
  return client;
}

interface ProjectRow {
  readonly id: string;
  readonly user_id: string;
  readonly kind: string;
  readonly title: string;
  readonly data: unknown;
  readonly created_at: string;
  readonly updated_at: string;
}

function toProject(row: ProjectRow) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    data: row.data,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

projectRoutes.get('/', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);

  const params = new URLSearchParams({
    user_id: `eq.${auth.userId}`,
    select: 'id,kind,title,data,created_at,updated_at',
    order: 'updated_at.desc',
    limit: '100',
  });
  const kind = c.req.query('kind');
  if (kind) params.set('kind', `eq.${kind}`);

  const rows = await client.select<ProjectRow>('projects', params);
  return ok(c, { items: rows.map(toProject), total: rows.length });
});

const createSchema = z
  .object({
    kind: z.enum(['ai', 'design', 'video']),
    title: z.string().max(200).default(''),
    data: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

projectRoutes.post('/', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);
  const body = parseOrThrow(createSchema, await c.req.json().catch(() => null));

  const rows = await client.insert<ProjectRow>('projects', {
    user_id: auth.userId,
    kind: body.kind,
    title: body.title,
    data: body.data,
  });
  return ok(c, { project: toProject(rows[0]!) }, 201);
});

projectRoutes.get('/:id', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);

  const rows = await client.select<ProjectRow>(
    'projects',
    new URLSearchParams({
      id: `eq.${c.req.param('id')}`,
      user_id: `eq.${auth.userId}`,
      select: 'id,kind,title,data,created_at,updated_at',
    }),
  );
  if (!rows[0]) throw AppError.notFound('That project could not be found.');
  return ok(c, { project: toProject(rows[0]) });
});

const updateSchema = z
  .object({
    title: z.string().max(200).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((v) => v.title !== undefined || v.data !== undefined, 'nothing to update');

projectRoutes.patch('/:id', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);
  const body = parseOrThrow(updateSchema, await c.req.json().catch(() => null));

  // Verify ownership BEFORE writing so a non-owner can never mutate another
  // user's project (the service-role client bypasses RLS).
  const existing = await client.select<{ user_id: string }>(
    'projects',
    new URLSearchParams({ id: `eq.${c.req.param('id')}`, select: 'user_id' }),
  );
  if (!existing[0] || existing[0].user_id !== auth.userId) {
    throw AppError.notFound('That project could not be found.');
  }

  const rows = await client.update<ProjectRow>('projects', c.req.param('id'), {
    ...(body.title === undefined ? {} : { title: body.title }),
    ...(body.data === undefined ? {} : { data: body.data }),
  });
  const owned = rows.find((r) => r.user_id === auth.userId);
  if (!owned) throw AppError.notFound('That project could not be found.');
  return ok(c, { project: toProject(owned) });
});

projectRoutes.delete('/:id', async (c) => {
  const auth = c.get('auth');
  if (!auth) throw AppError.unauthorized();
  const client = db(c);
  // Verify ownership first so a non-owner gets 404, not a silent delete.
  const existing = await client.select<{ user_id: string }>(
    'projects',
    new URLSearchParams({ id: `eq.${c.req.param('id')}`, select: 'user_id' }),
  );
  if (!existing[0] || existing[0].user_id !== auth.userId) {
    throw AppError.notFound('That project could not be found.');
  }
  await client.remove('projects', c.req.param('id'));
  return ok(c, { deleted: true });
});
