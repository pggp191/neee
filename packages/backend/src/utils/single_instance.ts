import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const INSTANCE_NAMES = ['gwen-backend', 'gwen-outbox-worker', 'gwen-stacy-whatsapp'] as const;
export type InstanceName = (typeof INSTANCE_NAMES)[number];

export type InstanceLock = {
  ok: true;
  name: InstanceName;
  pid: number;
  path: string;
  release: () => void;
};

export type InstanceLockDenied = {
  ok: false;
  name: InstanceName;
  reason: 'already_running' | 'lock_busy';
  pid: number | null;
  path: string;
};

export type InstanceLockResult = InstanceLock | InstanceLockDenied;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function defaultLockDir(): string {
  return resolve(repoRoot, 'data', 'locks');
}

export function lockFilePath(name: InstanceName, lockDir = defaultLockDir()): string {
  return resolve(lockDir, `${name}.lock`);
}

/** EPERM means the pid exists but we cannot signal it — still a live holder. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    return code === 'EPERM';
  }
}

export function isAddrInUse(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code: unknown }).code === 'EADDRINUSE',
  );
}

export function readLockPid(path: string): number | null {
  try {
    const first = readFileSync(path, 'utf8').split(/\r?\n/, 1)[0]?.trim() ?? '';
    const pid = Number.parseInt(first, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function stealStaleLock(path: string, isAlive: (pid: number) => boolean): boolean {
  const pid = readLockPid(path);
  if (pid !== null && isAlive(pid)) return false;
  try {
    unlinkSync(path);
  } catch {
    return false;
  }
  return true;
}

function writeExclusiveLock(path: string, pid: number): boolean {
  let fd: number | undefined;
  try {
    mkdirSync(dirname(path), { recursive: true });
    fd = openSync(path, 'wx');
    writeFileSync(fd, `${pid}\n`);
    return true;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    if (code === 'EEXIST') return false;
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function acquireInstanceLock(
  name: InstanceName,
  options: {
    lockDir?: string;
    pid?: number;
    isAlive?: (pid: number) => boolean;
  } = {},
): InstanceLockResult {
  const lockDir = options.lockDir ?? defaultLockDir();
  const path = lockFilePath(name, lockDir);
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? isPidAlive;
  let released = false;

  const release = (): void => {
    if (released) return;
    released = true;
    const holder = readLockPid(path);
    if (holder !== null && holder !== pid) return;
    try {
      unlinkSync(path);
    } catch {
      /* already gone */
    }
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (writeExclusiveLock(path, pid)) {
      return { ok: true, name, pid, path, release };
    }
    const holder = readLockPid(path);
    if (holder !== null && isAlive(holder) && holder !== pid) {
      return { ok: false, name, reason: 'already_running', pid: holder, path };
    }
    stealStaleLock(path, isAlive);
  }

  return { ok: false, name, reason: 'lock_busy', pid: readLockPid(path), path };
}

export async function probeGwenHealth(origin: string, timeoutMs = 800): Promise<boolean> {
  try {
    const res = await fetch(`${origin.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { status?: unknown };
    return body.status === 'ok' || body.status === 'degraded';
  } catch {
    return false;
  }
}

export function duplicateInstanceMessage(
  name: InstanceName,
  detail: { pid?: number | null; origin?: string },
): string {
  const pidBit = detail.pid ? ` (pid ${detail.pid})` : '';
  if (name === 'gwen-backend') {
    const where = detail.origin ?? 'the configured host:port';
    return `Gwen API already running at ${where}${pidBit}. Refusing a second instance.`;
  }
  if (name === 'gwen-outbox-worker') {
    return `Gwen outbox worker already running${pidBit}. Refusing a second instance.`;
  }
  return `Gwen Stacy WhatsApp already running${pidBit}. Refusing a second instance.`;
}
