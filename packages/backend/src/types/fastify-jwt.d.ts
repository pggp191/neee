import type { MagicLinkJwtPayload } from '@gwen/shared';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: MagicLinkJwtPayload;
    user: MagicLinkJwtPayload;
  }
}
