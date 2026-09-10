import { execFile, type ChildProcess } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { env } from '../config/env.js';

const trackedPids = new Set<number>();
let whisperLock: Promise<void> = Promise.resolve();

export const WHISPER_MAX_CONCURRENCY = 1;
/** Floor / documented default; runtime timeout is `env.WHISPER_TIMEOUT_MS`. */
export const WHISPER_TIMEOUT_MS = 60_000;

export function trackedVoicePids(): ReadonlySet<number> {
  return trackedPids;
}

export function trackChildProcess(child: ChildProcess): void {
  if (child.pid) trackedPids.add(child.pid);
  child.on('exit', () => {
    if (child.pid) trackedPids.delete(child.pid);
  });
}

export async function treeKill(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () =>
        resolve(),
      );
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/**
 * execFile argv array only. Never a shell string, never a detached spawn.
 */
export function execFileTracked(
  bin: string,
  args: string[],
  timeout: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        timeout,
        windowsHide: true,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        if (error) {
          if (child.pid) void treeKill(child.pid);
          reject(Object.assign(error, { stdout, stderr }));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
    trackChildProcess(child);
  });
}

export async function drainVoiceProcesses(): Promise<void> {
  const pids = [...trackedPids];
  await Promise.all(pids.map((pid) => treeKill(pid)));
  await new Promise((resolve) => setTimeout(resolve, env.WHISPER_KILL_GRACE_MS));
  await Promise.all([...trackedPids].map((pid) => treeKill(pid)));
}

export const drainVoicePipeline = drainVoiceProcesses;

export async function withWhisperLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = whisperLock;
  let release: () => void = () => undefined;
  whisperLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function unlinkVoiceTemps(paths: string[]): Promise<void> {
  await Promise.all(paths.map((filePath) => unlink(filePath).catch(() => undefined)));
}
