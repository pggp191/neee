import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { env } from '../config/env.js';
import { db, queryClient } from './client.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = resolve(here, '../../drizzle');
const grantReadonlyPath = resolve(here, '../../../../infra/sql/grant-readonly.sql');

async function runMigrations(): Promise<void> {
  console.log('Running PostgreSQL migrations...');
  try {
    await migrate(db, { migrationsFolder });
    console.log('Drizzle migrations applied.');

    // grant-readonly.sql wraps GRANTs in BEGIN/COMMIT. postgres.js refuses
    // explicit transactions on a pooled client (max > 1), so use a dedicated
    // single-connection client for this file.
    const grantClient = postgres(env.DATABASE_URL, { max: 1 });
    try {
      await grantClient.file(grantReadonlyPath);
      console.log('Re-applied infra/sql/grant-readonly.sql.');
    } finally {
      await grantClient.end();
    }
  } catch (error) {
    console.error('Migration failed:', error);
    process.exit(1);
  } finally {
    await queryClient.end();
  }
}

void runMigrations();
