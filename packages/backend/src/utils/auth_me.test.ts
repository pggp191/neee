import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SessionMeSchema } from '@gwen/shared';

describe('SessionMeSchema', () => {
  it('accepts a numeric from.id and never requires a password hash', () => {
    const parsed = SessionMeSchema.parse({
      userId: '5f60791c-55a0-41ed-9a33-80b163a42f2e',
      email: 'admin@example.com',
      role: 'admin',
      telegramUserId: '8844300287',
    });
    assert.equal(parsed.telegramUserId, '8844300287');
    assert.equal('passwordHash' in parsed, false);
  });

  it('treats a missing Telegram id as unlinked', () => {
    const parsed = SessionMeSchema.parse({
      userId: '5f60791c-55a0-41ed-9a33-80b163a42f2e',
      email: 'clerk@example.com',
      role: 'clerk',
      telegramUserId: null,
    });
    assert.equal(parsed.telegramUserId, null);
    assert.equal(SessionMeSchema.safeParse({ ...parsed, telegramUserId: '' }).success, true);
    assert.equal(SessionMeSchema.parse({ ...parsed, telegramUserId: '' }).telegramUserId, null);
  });
});
