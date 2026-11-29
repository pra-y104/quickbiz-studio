# Deployment

Render is the primary hosting platform for both the frontend and the API. This
document describes the Render deployment; Cloudflare is an optional supporting
service (DNS/security) only and is **not** used to host the main website or
backend.

## Target topology

| Part | Service | Free-tier notes |
|---|---|---|
| Web app | Render Static Site (`quickbiz-studio-web`) | Static hosting, free tier, SPA rewrite to `index.html` |
| API | Render Node web service (`quickbiz-studio-api`) | Node runtime, free plan, health check `/health` |
| Database + Auth | Supabase | Small free database, pausing after inactivity, rate-limited built-in email |
| Source | GitHub | Public or private repository, Actions minutes capped on private repos |
| Domain | Registrar of the owner's choice | Not free - the only certain early cost |

Both services deploy from branch `stage-6-p1-templates` with auto-deploy, defined
in `render.yaml`. Verify current limits on each provider's pricing page before
launch. Free tiers change.

## Build outputs

- `apps/web/dist` - static files served by the Render Static Site.
- `apps/api` - run with `tsx src/server-node.ts` on Render (no bundling step).
  The `wrangler` scripts remain an optional secondary target only.

## Steps (Render)

1. **Web (Static Site)**: Render Blueprint creates `quickbiz-studio-web` from
   `render.yaml` (root `.`, build `pnpm install --frozen-lockfile && pnpm --filter
   @quickbiz/web build`, publish `apps/web/dist`, SPA rewrite `/* -> /index.html`).
2. **API (Node web service)**: Render creates `quickbiz-studio-api` (start
   `pnpm --filter @quickbiz/api exec tsx src/server-node.ts`, health `/health`).
   Set secrets in the Render dashboard (`sync: false`), and `ALLOWED_ORIGINS` to
   the real frontend origin (`https://quickbiz-studio-web.onrender.com`).
3. **Database**: create the production Supabase project, apply migrations in order,
   store the service-role key as a Render secret only.
4. **Preview**: verify every flow on a preview URL from an Android phone before
   promoting to production.
5. **Custom domain**: attach the domain to the Render services.
6. **Rollback**: Render keeps previous deploys; database changes are additive-first
   so a code rollback does not corrupt data.

## What must never be deployed

- Real keys or `.dev.vars` contents.
- Placeholder payment flows that could create a real charge.
- Any statement of "deployed" that has not been verified with a live request.

## Environment separation

Use a separate Supabase project for preview and production once payments exist.
Never test payment flows against production data.
