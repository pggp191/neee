import {
  InboundBurstItemSchema,
  InboundBurstSchema,
  type InboundBurst,
  type InboundBurstItem,
} from '@gwen/shared';

export const WA_BURST_INDEX_KEY = 'wa:burst:index';

/** W3 Redis key for one contact's coalesced inbound window. */
export function waBurstKey(phoneNumber: string): string {
  return `wa:burst:${phoneNumber}`;
}

export function waBurstNextKey(phoneNumber: string): string {
  return `wa:burst:${phoneNumber}:next`;
}

export function waBurstInflightKey(phoneNumber: string): string {
  return `wa:burst:${phoneNumber}:inflight`;
}

export function waBurstUpdatedKey(phoneNumber: string): string {
  return `wa:burst:${phoneNumber}:updated`;
}

export function waBurstJidKey(phoneNumber: string): string {
  return `wa:burst:${phoneNumber}:jid`;
}

export const burstItemsKey = waBurstKey;
export const burstNextKey = waBurstNextKey;
export const burstInflightKey = waBurstInflightKey;
export const burstUpdatedKey = waBurstUpdatedKey;
export const burstJidKey = waBurstJidKey;
export const STACY_BURST_INDEX_KEY = WA_BURST_INDEX_KEY;

/**
 * W3: Redis burst buffer is keyed on E.164 for 1:1 chats and on the group JID
 * for groups (`@g.us`).
 */
export function burstPhoneNumber(contactKey: string): string {
  if (contactKey.endsWith('@g.us')) return contactKey;
  const local = contactKey.replace(/@.*$/, '');
  const digits = local.replace(/[^\d]/g, '');
  return digits ? `+${digits}` : contactKey;
}

export type BurstRedisClient = {
  rpush(key: string, ...values: string[]): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  del(...keys: string[]): Promise<unknown>;
  set(key: string, value: string, nx?: 'NX'): Promise<string | null>;
  get(key: string): Promise<string | null>;
  exists(...keys: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<unknown>;
  srem(key: string, ...members: string[]): Promise<unknown>;
  smembers(key: string): Promise<string[]>;
};

export function ioredisBurstClient(redis: {
  rpush(key: string, ...values: string[]): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  del(...keys: string[]): Promise<unknown>;
  set(key: string, value: string, ...rest: unknown[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  exists(...keys: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<unknown>;
  srem(key: string, ...members: string[]): Promise<unknown>;
  smembers(key: string): Promise<string[]>;
}): BurstRedisClient {
  return {
    rpush: (key, ...values) => redis.rpush(key, ...values),
    lrange: (key, start, stop) => redis.lrange(key, start, stop),
    del: (...keys) => (keys.length === 0 ? Promise.resolve(0) : redis.del(...keys)),
    set: async (key, value, nx) => {
      const result = nx === 'NX' ? await redis.set(key, value, 'NX') : await redis.set(key, value);
      return result === 'OK' ? 'OK' : null;
    },
    get: (key) => redis.get(key),
    exists: (...keys) => redis.exists(...keys),
    sadd: (key, ...members) => redis.sadd(key, ...members),
    srem: (key, ...members) => redis.srem(key, ...members),
    smembers: (key) => redis.smembers(key),
  };
}

export function encodeBurstItem(item: InboundBurstItem): string {
  return JSON.stringify({
    ...item,
    receivedAt: item.receivedAt instanceof Date ? item.receivedAt.toISOString() : item.receivedAt,
  });
}

export function decodeBurstItem(raw: string): InboundBurstItem {
  return InboundBurstItemSchema.parse(JSON.parse(raw));
}

function parseItem(raw: string): InboundBurstItem | null {
  try {
    return decodeBurstItem(raw);
  } catch {
    return null;
  }
}

export class BurstCoalescer {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly redis: BurstRedisClient,
    private readonly windowMs: number,
    private readonly onFlush: (burst: InboundBurst) => Promise<void>,
    private readonly clock: () => number = Date.now,
    private readonly enableTimers: boolean = true,
  ) {}

  async ingestItem(contactKey: string, item: InboundBurstItem): Promise<void> {
    const phone = burstPhoneNumber(contactKey);
    const encoded = encodeBurstItem(item);
    await this.redis.set(waBurstJidKey(phone), contactKey);
    await this.redis.sadd(WA_BURST_INDEX_KEY, phone);

    if ((await this.redis.exists(waBurstInflightKey(phone))) > 0) {
      await this.redis.rpush(waBurstNextKey(phone), encoded);
      return;
    }

    await this.redis.rpush(waBurstKey(phone), encoded);
    await this.redis.set(waBurstUpdatedKey(phone), String(this.clock()));
    this.resetTimer(contactKey, phone);
  }

  async flush(contactKey: string): Promise<void> {
    const phone = burstPhoneNumber(contactKey);
    this.clearTimer(phone);

    const claimed = await this.redis.set(waBurstInflightKey(phone), '1', 'NX');
    if (claimed !== 'OK') return;

    try {
      const rawItems = await this.redis.lrange(waBurstKey(phone), 0, -1);
      await this.redis.del(waBurstKey(phone));
      const items = rawItems.map(parseItem).filter((item): item is InboundBurstItem => item !== null);
      if (items.length === 0) return;

      const storedJid = (await this.redis.get(waBurstJidKey(phone))) ?? contactKey;
      const burst = InboundBurstSchema.parse({ contactKey: storedJid, items });
      await this.onFlush(burst);
    } finally {
      const nextRaw = await this.redis.lrange(waBurstNextKey(phone), 0, -1);
      await this.redis.del(waBurstNextKey(phone), waBurstInflightKey(phone));
      if (nextRaw.length > 0) {
        await this.redis.rpush(waBurstKey(phone), ...nextRaw);
        await this.redis.set(waBurstUpdatedKey(phone), String(this.clock()));
        await this.flush(contactKey);
        return;
      }
      const remaining = await this.redis.lrange(waBurstKey(phone), 0, -1);
      if (remaining.length === 0) {
        await this.redis.srem(WA_BURST_INDEX_KEY, phone);
        await this.redis.del(waBurstUpdatedKey(phone), waBurstJidKey(phone));
      }
    }
  }

  /** Recovery / sliding-window close: flush contacts whose last append is older than the window. */
  async flushDue(now: number = this.clock()): Promise<void> {
    const phones = await this.redis.smembers(WA_BURST_INDEX_KEY);
    for (const phone of phones) {
      if ((await this.redis.exists(waBurstInflightKey(phone))) > 0) continue;
      const updatedRaw = await this.redis.get(waBurstUpdatedKey(phone));
      const updatedAt = updatedRaw ? Number(updatedRaw) : 0;
      if (!Number.isFinite(updatedAt) || now - updatedAt < this.windowMs) continue;
      const jid = (await this.redis.get(waBurstJidKey(phone))) ?? phone;
      await this.flush(jid);
    }
  }

  private resetTimer(contactKey: string, phone: string): void {
    if (!this.enableTimers) return;
    this.clearTimer(phone);
    this.timers.set(
      phone,
      setTimeout(() => {
        this.timers.delete(phone);
        void this.flush(contactKey);
      }, this.windowMs),
    );
  }

  private clearTimer(phone: string): void {
    const timer = this.timers.get(phone);
    if (timer) clearTimeout(timer);
    this.timers.delete(phone);
  }
}
