import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InboundBurst, InboundBurstItem } from '@gwen/shared';
import {
  BurstCoalescer,
  burstPhoneNumber,
  waBurstInflightKey,
  waBurstKey,
  waBurstNextKey,
  type BurstRedisClient,
} from './stacy_burst.js';

class MemoryBurstRedis implements BurstRedisClient {
  private readonly lists = new Map<string, string[]>();
  private readonly strings = new Map<string, string>();
  private readonly sets = new Map<string, Set<string>>();

  async rpush(key: string, ...values: string[]): Promise<number> {
    const list = this.lists.get(key) ?? [];
    list.push(...values);
    this.lists.set(key, list);
    return list.length;
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    const list = this.lists.get(key) ?? [];
    const end = stop < 0 ? list.length + stop + 1 : stop + 1;
    return list.slice(start, Math.max(end, 0));
  }

  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      const hit = this.lists.delete(key) || this.strings.delete(key) || this.sets.delete(key);
      if (hit) removed += 1;
    }
    return removed;
  }

  async set(key: string, value: string, nx?: 'NX'): Promise<string | null> {
    if (nx === 'NX' && this.strings.has(key)) return null;
    this.strings.set(key, value);
    return 'OK';
  }

  async get(key: string): Promise<string | null> {
    return this.strings.get(key) ?? null;
  }

  async exists(...keys: string[]): Promise<number> {
    return keys.filter(
      (key) => this.lists.has(key) || this.strings.has(key) || this.sets.has(key),
    ).length;
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    this.sets.set(key, set);
    for (const member of members) set.add(member);
    return set.size;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key);
    if (!set) return 0;
    for (const member of members) set.delete(member);
    return 0;
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }
}

function textItem(body: string, at: Date): InboundBurstItem {
  return { kind: 'text', body, receivedAt: at };
}

describe('W3 Redis burst keys', () => {
  it('keys 1:1 chats on E.164 as wa:burst:${phoneNumber}', () => {
    const phone = burstPhoneNumber('919876543210@s.whatsapp.net');
    assert.equal(phone, '+919876543210');
    assert.equal(waBurstKey(phone), 'wa:burst:+919876543210');
  });

  it('keys groups on the group JID, not the sender', () => {
    const group = '120363042@g.us';
    assert.equal(burstPhoneNumber(group), group);
    assert.equal(waBurstKey(group), 'wa:burst:120363042@g.us');
  });
});

describe('BurstCoalescer sliding window', () => {
  it('coalesces messages inside 10s into one InboundBurstSchema payload', async () => {
    const redis = new MemoryBurstRedis();
    let now = 0;
    const flushed: InboundBurst[] = [];
    const coalescer = new BurstCoalescer(
      redis,
      10_000,
      async (burst) => {
        flushed.push(burst);
      },
      () => now,
      false,
    );

    const contact = '919876543210@s.whatsapp.net';
    await coalescer.ingestItem(contact, textItem('120 set', new Date(0)));
    now = 3_000;
    await coalescer.ingestItem(contact, textItem('gift collection', new Date(3_000)));

    now = 9_000;
    await coalescer.flushDue(now);
    assert.equal(flushed.length, 0);

    now = 13_001;
    await coalescer.flushDue(now);
    assert.equal(flushed.length, 1);
    assert.equal(flushed[0]?.contactKey, contact);
    assert.equal(flushed[0]?.items.length, 2);
    assert.equal(
      flushed[0]?.items.some((item) => 'totalAmount' in item || 'extractedData' in item),
      false,
    );
  });

  it('parks a mid-flush message on the next buffer instead of a second in-flight turn', async () => {
    const redis = new MemoryBurstRedis();
    let now = 0;
    const flushed: InboundBurst[] = [];
    const contact = '919876543210@s.whatsapp.net';
    const coalescer = new BurstCoalescer(
      redis,
      10_000,
      async (burst) => {
        flushed.push(burst);
        if (flushed.length === 1) {
          await coalescer.ingestItem(contact, textItem('late bubble', new Date(now)));
        }
      },
      () => now,
      false,
    );

    await coalescer.ingestItem(contact, textItem('first', new Date(0)));
    now = 10_000;
    await coalescer.flushDue(now);
    assert.equal(flushed.length, 2);
    assert.equal(flushed[0]?.items[0] && flushed[0].items[0].kind === 'text' ? flushed[0].items[0].body : '', 'first');
    assert.equal(flushed[1]?.items[0] && flushed[1].items[0].kind === 'text' ? flushed[1].items[0].body : '', 'late bubble');
    assert.equal(waBurstNextKey(burstPhoneNumber(contact)), 'wa:burst:+919876543210:next');
    assert.equal(waBurstInflightKey(burstPhoneNumber(contact)), 'wa:burst:+919876543210:inflight');
  });

  it('coalesces text + document stub + voice without allocating invoices.id', async () => {
    const redis = new MemoryBurstRedis();
    const flushed: InboundBurst[] = [];
    const coalescer = new BurstCoalescer(
      redis,
      10_000,
      async (burst) => {
        flushed.push(burst);
      },
      () => 20_000,
      false,
    );
    const contact = '919876543210@s.whatsapp.net';
    await coalescer.ingestItem(contact, textItem('120 set gift', new Date(0)));
    await coalescer.ingestItem(contact, {
      kind: 'document',
      intakeJobId: '11111111-1111-4111-8111-111111111111',
      mimeType: 'image/jpeg',
      originalPath: './uploads/documents/wa_challan.jpg',
      receivedAt: new Date(1),
    });
    await coalescer.ingestItem(contact, {
      kind: 'voice',
      transcript: 'challan 120 set',
      sourcePath: './uploads/voice/wa_note.ogg',
      timedOut: false,
      receivedAt: new Date(2),
    });
    await coalescer.flush(contact);
    assert.equal(flushed.length, 1);
    assert.equal(flushed[0]?.items.length, 3);
    assert.equal(flushed[0]?.items.some((item) => 'invoiceId' in item || 'totalAmount' in item), false);
  });
});
