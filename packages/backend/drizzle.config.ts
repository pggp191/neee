import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRootEnv = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');
dotenv.config({ path: repoRootEnv });
dotenv.config();

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
  return url;
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: requireDatabaseUrl(),
  },
  verbose: true,
  strict: true,
});
