import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { testEnv } from './test-env';

/**
 * Admin template manager, media status and email status endpoints.
 *
 * These sections are backed by real, already-available data (the shared creative
 * template catalogue, the media adapter registry, and email configuration), so
 * they report `available: true` without a database. Authorization is enforced
 * server-side: a non-admin gets 403.
 */

const JWT_SECRET = 'test-secret-value-that-is-long-enough';
const secretKey = new TextEncoder().encode(JWT_SECRET);
const ADMIN_USER_ID = 'admin-user-123';

async function signToken(sub = ADMIN_USER_ID): Promise<string> {
  return new SignJWT({ email: 'owner@quickbiz.test', role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

const adminEnv = () => testEnv({ SUPABASE_JWT_SECRET: JWT_SECRET, ADMIN_USER_IDS: ADMIN_USER_ID });

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe('GET /api/v1/admin/templates', () => {
  it('forbids a non-admin (403)', async () => {
    const token = await signToken('regular-user');
    const res = await createApp().request(
      '/api/v1/admin/templates',
      { headers: auth(token) },
      adminEnv(),
    );
    expect(res.status).toBe(403);
  });

  it('returns the real template catalogue with counts and packs', async () => {
    const token = await signToken();
    const res = await createApp().request(
      '/api/v1/admin/templates',
      { headers: auth(token) },
      adminEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        available: boolean;
        editable: boolean;
        total: number;
        published: number;
        packs: string[];
        templates: { id: string; pack: string; tier: string; status: string }[];
      };
    };
    expect(body.data.available).toBe(true);
    expect(body.data.editable).toBe(false);
    expect(body.data.total).toBe(body.data.templates.length);
    expect(body.data.total).toBeGreaterThan(0);
    expect(body.data.packs.length).toBeGreaterThan(0);
    for (const template of body.data.templates) {
      expect(template.id.length).toBeGreaterThan(0);
      expect(['free', 'premium']).toContain(template.tier);
      expect(['published', 'retired']).toContain(template.status);
    }
  });
});

describe('GET /api/v1/admin/media-status', () => {
  it('reports unconfigured with no media provider and null prices', async () => {
    const token = await signToken();
    const res = await createApp().request(
      '/api/v1/admin/media-status',
      { headers: auth(token) },
      adminEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        available: boolean;
        configured: boolean;
        creditPrices: { image: number | null; video: number | null };
      };
    };
    expect(body.data.available).toBe(true);
    expect(body.data.configured).toBe(false);
    expect(body.data.creditPrices.image).toBeNull();
    expect(body.data.creditPrices.video).toBeNull();
  });

  it('reflects approved media prices', async () => {
    const token = await signToken();
    const res = await createApp().request(
      '/api/v1/admin/media-status',
      { headers: auth(token) },
      testEnv({
        SUPABASE_JWT_SECRET: JWT_SECRET,
        ADMIN_USER_IDS: ADMIN_USER_ID,
        AI_MEDIA_CREDIT_PRICES: '{"image":4,"video":20}',
      }),
    );
    const body = (await res.json()) as {
      data: { creditPrices: { image: number | null; video: number | null } };
    };
    expect(body.data.creditPrices.image).toBe(4);
    expect(body.data.creditPrices.video).toBe(20);
  });
});

describe('GET /api/v1/admin/email-status', () => {
  it('reports not configured without Resend credentials', async () => {
    const token = await signToken();
    const res = await createApp().request(
      '/api/v1/admin/email-status',
      { headers: auth(token) },
      adminEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { available: boolean; configured: boolean } };
    expect(body.data.available).toBe(true);
    expect(body.data.configured).toBe(false);
  });

  it('reports configured when key and sender are present', async () => {
    const token = await signToken();
    const res = await createApp().request(
      '/api/v1/admin/email-status',
      { headers: auth(token) },
      testEnv({
        SUPABASE_JWT_SECRET: JWT_SECRET,
        ADMIN_USER_IDS: ADMIN_USER_ID,
        RESEND_API_KEY: 're_test',
        RESEND_FROM_EMAIL: 'QuickBiz <noreply@quickbiz.test>',
      }),
    );
    const body = (await res.json()) as { data: { configured: boolean } };
    expect(body.data.configured).toBe(true);
  });
});
