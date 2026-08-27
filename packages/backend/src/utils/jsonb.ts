/**
 * drizzle-orm + postgres.js serialise JS objects to jsonb.
 * Passing JSON.stringify(...) stores a JSON string (double-encoded).
 */
export function assertJsonbObject(value: unknown, label: string): void {
  if (typeof value === 'string') {
    throw new Error(
      `${label} must be passed as a JavaScript object for jsonb; JSON.stringify would double-encode`,
    );
  }
}
