import type { FastifyPluginAsync } from 'fastify';
import { StacyQrSchema, StacyStatusSchema } from '@gwen/shared';
import { requireRole } from '../middleware/rbac.js';
import { StacySessionManager } from '../stacy_live/session_manager.js';

/**
 * W3 live session for admins. Status/QR are snapshots from `data/whatsapp_auth/`
 * when the dedicated Stacy worker owns the Baileys socket (never a second login).
 */
export const stacyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/api/stacy/status',
    { preHandler: requireRole('admin') },
    async () => {
      return StacyStatusSchema.parse(await StacySessionManager.getStatus());
    },
  );

  fastify.get(
    '/api/stacy/qr',
    { preHandler: requireRole('admin') },
    async (_request, reply) => {
      const qr = await StacySessionManager.getQr();
      if (!qr) {
        return reply.status(404).send({ error: 'QR not available' });
      }
      return StacyQrSchema.parse(qr);
    },
  );
};
