import { Hono } from 'hono';
import { ok } from '../lib/response';
import { adminRoutes } from './admin';
import { aiRoutes } from './ai';
import { mediaRoutes } from './media';
import { meRoutes } from './me';
import { metaRoutes } from './meta';
import { toolRoutes } from './tools';
import { paymentRoutes } from './payments';
import { walletRoutes } from './wallet';
import { referralRoutes } from './referrals';
import { projectRoutes } from './projects';
import { translateRoutes } from './translate';
import type { AppContext } from '../types/context';

export const apiRoutes = new Hono<AppContext>();

apiRoutes.get('/', (c) =>
  ok(c, {
    apiVersion: 'v1',
    endpoints: [
      'GET /api/v1/meta',
      'GET /api/v1/tools',
      'GET /api/v1/ai/status',
      'GET /api/v1/ai/image/status · POST /api/v1/ai/image/generate',
      'GET /api/v1/ai/video/status · POST /api/v1/ai/video/generate',
      'GET /api/v1/payments (provider status, checkout, verify, webhook)',
      'GET /api/v1/wallet (balance + transaction history)',
      'GET /api/v1/referrals (referral code + attributions)',
      'GET /api/v1/projects (saved AI/design/video projects)',
      'GET /api/v1/me',
      'GET /api/v1/admin (admin only)',
    ],
  }),
);

apiRoutes.route('/meta', metaRoutes);
apiRoutes.route('/tools', toolRoutes);
apiRoutes.route('/ai', aiRoutes);
apiRoutes.route('/ai', mediaRoutes);
apiRoutes.route('/me', meRoutes);
apiRoutes.route('/payments', paymentRoutes);
apiRoutes.route('/wallet', walletRoutes);
apiRoutes.route('/referrals', referralRoutes);
apiRoutes.route('/projects', projectRoutes);
apiRoutes.route('/translate', translateRoutes);
apiRoutes.route('/admin', adminRoutes);
