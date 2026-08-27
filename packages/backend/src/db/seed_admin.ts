/**
 * First admin identity. Workflow: W16 login + W15 / Telegram HITL.
 * Password hashing is argon2id (CLAUDE.md §12). Never bcrypt. Never a hardcoded
 * password or TELEGRAM_ADMIN_CHAT_ID (a group chat id is not from.id).
 *
 * Re-run updates telegram_user_id / role / is_active for the same email.
 * It does not overwrite password_hash, so a changed password survives.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, argon2id } from 'argon2';
import { db, queryClient } from './client.js';
import { users } from './schema.js';
import { env } from '../config/env.js';

const PLACEHOLDER_PASSWORD = 'change_me_before_first_run';
const PLACEHOLDER_TELEGRAM = 'your_numeric_telegram_user_id';

export async function seedAdminUser(): Promise<{
  id: string;
  email: string;
  telegramLinked: boolean;
}> {
  if (env.SEED_ADMIN_PASSWORD === PLACEHOLDER_PASSWORD) {
    throw new Error(
      'SEED_ADMIN_PASSWORD is still the placeholder. Set a real password in .env before seeding.',
    );
  }

  // Telegram user ids are allocated by Telegram (callback from.id). Inventing one
  // would let a stranger's tap authenticate as this admin. Placeholder → unlinked;
  // bind later via POST /api/auth/link-telegram. Never TELEGRAM_ADMIN_CHAT_ID.
  const telegramRaw = env.SEED_ADMIN_TELEGRAM_ID.trim();
  const telegramLinked =
    telegramRaw !== PLACEHOLDER_TELEGRAM && telegramRaw !== '' && /^\d+$/.test(telegramRaw);
  if (telegramRaw !== PLACEHOLDER_TELEGRAM && telegramRaw !== '' && !telegramLinked) {
    throw new Error(
      'SEED_ADMIN_TELEGRAM_ID must be digits (callback from.id) or the placeholder to leave Telegram unlinked.',
    );
  }
  const telegramUserId = telegramLinked ? telegramRaw : null;

  const passwordHash = await hash(env.SEED_ADMIN_PASSWORD, {
    type: argon2id,
  });

  const [admin] = await db
    .insert(users)
    .values({
      email: env.SEED_ADMIN_EMAIL.trim().toLowerCase(),
      passwordHash,
      fullName: 'System Administrator',
      role: 'admin',
      telegramUserId,
      isActive: true,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        ...(telegramUserId ? { telegramUserId } : {}),
        role: 'admin',
        isActive: true,
      },
    })
    .returning({ id: users.id, email: users.email });

  if (!admin) {
    throw new Error('Admin seed returned no row.');
  }
  return { ...admin, telegramLinked };
}

async function main(): Promise<void> {
  const admin = await seedAdminUser();
  console.log(`Admin user seeded: ${admin.email} (id ${admin.id})`);
  console.log(
    admin.telegramLinked
      ? 'Telegram callbacks bind to SEED_ADMIN_TELEGRAM_ID. Change SEED_ADMIN_PASSWORD after first login.'
      : 'Telegram is unlinked. Sign in on the PWA, then Link Telegram with callback from.id. Change the password after first login.',
  );
  await queryClient.end();
}

const thisFile = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked && path.normalize(thisFile) === path.normalize(invoked)) {
  void main().catch((err) => {
    console.error('Failed to seed admin:', err);
    process.exit(1);
  });
}
