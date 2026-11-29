import { serve } from '@hono/node-server';
import { createApp } from './app';
import type { Bindings } from './config/env';
import { initNodeSentry } from './monitoring/node-sentry';

/**
 * Node.js entry point for non-Workers hosts (Render).
 *
 * The Hono application is runtime-agnostic. This adapter feeds a Node HTTP
 * server with the same fetch handler the Worker uses, passing the process
 * environment as the bindings object. No application logic changes between
 * hosts; only this thin entry differs.
 *
 * Run with: pnpm --filter @quickbiz/api exec tsx src/server-node.ts
 */
const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
const env = (proc?.env ?? {}) as unknown as Bindings;

// Initialise Sentry as early as possible so startup and request errors are
// captured. Reads SENTRY_DSN only; a no-op when it is unset. The DSN itself is
// never logged.
const sentry = initNodeSentry(env as unknown as Record<string, string | undefined>);
console.log(
  sentry.initialised
    ? 'quickbiz-studio-api: error monitoring enabled'
    : 'quickbiz-studio-api: error monitoring disabled (no SENTRY_DSN)',
);

const app = createApp();

const port = Number(proc?.env?.PORT ?? 8787);

serve(
  {
    fetch: (request: Request) => app.fetch(request, env),
    port,
  },
  (info) => {
    console.log(`quickbiz-studio-api listening on port ${info.port}`);
  },
);
