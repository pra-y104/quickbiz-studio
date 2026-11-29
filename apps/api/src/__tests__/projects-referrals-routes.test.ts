import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Projects + referrals route tests with a mocked service-role DB client. Proves
 * ownership scoping (no IDOR), self-referral/duplicate rejection and fail-closed
 * behavior when the DB is unconfigured.
 */

const state = vi.hoisted(() => ({
  configured: true,
  projects: [] as {
    id: string;
    user_id: string;
    kind: string;
    title: string;
    data: unknown;
    created_at: string;
    updated_at: string;
  }[],
  codes: [] as { user_id: string; code: string }[],
  attributions: [] as {
    id: string;
    referrer_id: string;
    referee_id: string;
    status: string;
    reward_minor: number;
    created_at: string;
    rewarded_at: string | null;
  }[],
  seq: 0,
}));

vi.mock('../db/client', () => {
  const db = {
    id: 'fake',
    isConfigured: () => state.configured,
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === 'referral_set_code') {
        if (state.codes.some((c) => c.user_id === args.p_user_id))
          throw new Error('code already set');
        state.codes.push({ user_id: String(args.p_user_id), code: String(args.p_code) });
        return null;
      }
      if (fn === 'referral_attribute') {
        const code = String(args.p_code);
        const referee = String(args.p_referee_id);
        const found = state.codes.find((c) => c.code === code);
        if (!found) throw new Error('unknown referral code');
        if (found.user_id === referee) throw new Error('self-referral refused');
        if (state.attributions.some((a) => a.referee_id === referee))
          throw new Error('already attributed');
        const id = `attr-${++state.seq}`;
        state.attributions.push({
          id,
          referrer_id: found.user_id,
          referee_id: referee,
          status: 'pending',
          reward_minor: 0,
          created_at: '2026-01-01T00:00:00Z',
          rewarded_at: null,
        });
        return id;
      }
      return null;
    },
    async select(table: string, params: URLSearchParams) {
      if (table === 'projects') {
        const uid = (params.get('user_id') ?? '').replace('eq.', '');
        const id = params.get('id');
        return state.projects.filter(
          (p) => (uid ? p.user_id === uid : true) && (id ? p.id === id.replace('eq.', '') : true),
        );
      }
      if (table === 'referral_codes') {
        const uid = (params.get('user_id') ?? '').replace('eq.', '');
        return state.codes.filter((c) => c.user_id === uid).map((c) => ({ code: c.code }));
      }
      if (table === 'referral_attributions') {
        const rid = (params.get('referrer_id') ?? '').replace('eq.', '');
        return state.attributions.filter((a) => a.referrer_id === rid);
      }
      return [];
    },
    async insert(_table: string, row: Record<string, unknown>) {
      if (_table === 'projects') {
        const p = {
          id: `p-${++state.seq}`,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          ...row,
        };
        state.projects.push(p as (typeof state.projects)[number]);
        return [p];
      }
      return [];
    },
    async update(_table: string, id: string, patch: Record<string, unknown>) {
      const p = state.projects.find((x) => x.id === id);
      if (!p) return [];
      Object.assign(p, patch, { updated_at: '2026-01-02T00:00:00Z' });
      return [p];
    },
    async remove(_table: string, id: string) {
      state.projects = state.projects.filter((p) => p.id !== id);
    },
  };
  return { createSupabaseDb: () => db, DbError: class extends Error {}, UnconfiguredDb: class {} };
});

const JWT_SECRET = 'test-secret-value-that-is-long-enough';
const secretKey = new TextEncoder().encode(JWT_SECRET);

function token(subject: string): Promise<string> {
  return new SignJWT({
    email: `${subject}@example.com`,
    role: 'authenticated',
    email_verified: true,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

const env = () => testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET });

function req(method: string, path: string, jwt: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${jwt}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return createApp().request(
    path,
    { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    env(),
  );
}

beforeEach(() => {
  state.configured = true;
  state.projects = [];
  state.codes = [];
  state.attributions = [];
  state.seq = 0;
});

describe('projects routes', () => {
  it('fails closed (503) when the database is unconfigured', async () => {
    state.configured = false;
    const res = await req('GET', '/api/v1/projects', await token('u1'));
    expect(res.status).toBe(503);
  });

  it('creates and lists only the caller’s projects', async () => {
    const a = await token('u1');
    await req('POST', '/api/v1/projects', a, { kind: 'design', title: 'Cover', data: { x: 1 } });
    await req('POST', '/api/v1/projects', await token('u2'), {
      kind: 'ai',
      title: 'Other',
      data: {},
    });

    const list = await req('GET', '/api/v1/projects', a);
    const body = (await list.json()) as { data: { items: { title: string }[] } };
    expect(body.data.items.map((i) => i.title)).toEqual(['Cover']);
  });

  it('forbids updating another user’s project (IDOR)', async () => {
    await req('POST', '/api/v1/projects', await token('u2'), {
      kind: 'ai',
      title: 'Other',
      data: {},
    });
    const otherId = state.projects[0]!.id;
    const res = await req('PATCH', `/api/v1/projects/${otherId}`, await token('u1'), {
      title: 'hacked',
    });
    expect(res.status).toBe(404);
    expect(state.projects[0]!.title).toBe('Other'); // unchanged
  });

  it('updates and deletes the caller’s own project', async () => {
    const a = await token('u1');
    await req('POST', '/api/v1/projects', a, { kind: 'video', title: 'Clip', data: {} });
    const id = state.projects[0]!.id;

    const patch = await req('PATCH', `/api/v1/projects/${id}`, a, { title: 'Clip v2' });
    expect(patch.status).toBe(200);

    const del = await req('DELETE', `/api/v1/projects/${id}`, a);
    expect(del.status).toBe(200);
    expect(state.projects).toHaveLength(0);
  });
});

describe('referrals routes', () => {
  it('sets a code once and rejects a second set', async () => {
    const a = await token('u1');
    const first = await req('POST', '/api/v1/referrals/code', a, { code: 'ALI2024' });
    expect(first.status).toBe(201);
    const second = await req('POST', '/api/v1/referrals/code', a, { code: 'OTHER99' });
    expect(second.status).toBe(409);
  });

  it('attributes a referee and rejects self-referral', async () => {
    await req('POST', '/api/v1/referrals/code', await token('ref'), { code: 'REF2024' });

    const self = await req('POST', '/api/v1/referrals/attribute', await token('ref'), {
      code: 'REF2024',
    });
    expect(self.status).toBe(400);

    const ok = await req('POST', '/api/v1/referrals/attribute', await token('newbie'), {
      code: 'REF2024',
    });
    expect(ok.status).toBe(201);
  });

  it('rejects a duplicate attribution', async () => {
    await req('POST', '/api/v1/referrals/code', await token('ref'), { code: 'REF2024' });
    await req('POST', '/api/v1/referrals/attribute', await token('newbie'), { code: 'REF2024' });
    const dup = await req('POST', '/api/v1/referrals/attribute', await token('newbie'), {
      code: 'REF2024',
    });
    expect(dup.status).toBe(409);
  });

  it('shows the referrer their attributions', async () => {
    const ref = await token('ref');
    await req('POST', '/api/v1/referrals/code', ref, { code: 'REF2024' });
    await req('POST', '/api/v1/referrals/attribute', await token('newbie'), { code: 'REF2024' });

    const res = await req('GET', '/api/v1/referrals', ref);
    const body = (await res.json()) as { data: { code: string; attributions: unknown[] } };
    expect(body.data.code).toBe('REF2024');
    expect(body.data.attributions).toHaveLength(1);
  });
});
