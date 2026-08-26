import postgres from 'postgres';
import { env } from '../config/env.js';

let readonlySql: ReturnType<typeof postgres> | null = null;

export function getReadonlySql() {
  if (!env.DATABASE_URL_READONLY) {
    throw new Error('DATABASE_URL_READONLY is not set');
  }
  if (!readonlySql) {
    readonlySql = postgres(env.DATABASE_URL_READONLY, {
      max: 4,
      idle_timeout: 10,
      connect_timeout: 10,
    });
  }
  return readonlySql;
}

export async function closeReadonlySql(): Promise<void> {
  if (readonlySql) {
    await readonlySql.end({ timeout: 5 });
    readonlySql = null;
  }
}
