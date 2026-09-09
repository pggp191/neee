/**
 * W3 Redis burst buffer.
 *
 * CLAUDE.md names the keys `stacy:burst:` / `stacy:burst-next:` / `stacy:inflight:`.
 * The live prefix is `wa:burst:` (see `stacy_burst.ts` and its tests). This module
 * does not open a second buffer — `stacyBurstKey` is an alias of `waBurstKey`.
 */
export {
  BurstCoalescer,
  STACY_BURST_INDEX_KEY,
  WA_BURST_INDEX_KEY,
  burstInflightKey,
  burstItemsKey,
  burstJidKey,
  burstNextKey,
  burstPhoneNumber,
  burstUpdatedKey,
  decodeBurstItem,
  encodeBurstItem,
  ioredisBurstClient,
  waBurstInflightKey,
  waBurstJidKey,
  waBurstKey,
  waBurstNextKey,
  waBurstUpdatedKey,
  type BurstRedisClient,
} from '../agents/stacy_burst.js';

export { waBurstKey as stacyBurstKey } from '../agents/stacy_burst.js';
export { waBurstNextKey as stacyBurstNextKey } from '../agents/stacy_burst.js';
export { waBurstInflightKey as stacyBurstInflightKey } from '../agents/stacy_burst.js';
