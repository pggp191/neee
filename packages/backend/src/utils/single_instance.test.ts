import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  acquireInstanceLock,
  duplicateInstanceMessage,
  isAddrInUse,
  isPidAlive,
  lockFilePath,
  probeGwenHealth,
  readLockPid,
} from './single_instance.js';

describe('isPidAlive', () => {
  it('treats this process as alive and 0 / garbage as dead', () => {
    assert.equal(isPidAlive(process.pid), true);
    assert.equal(isPidAlive(0), false);
    assert.equal(isPidAlive(-1), false);
  });
});

describe('isAddrInUse', () => {
  it('matches Node EADDRINUSE and ignores other errors', () => {
    assert.equal(isAddrInUse({ code: 'EADDRINUSE' }), true);
    assert.equal(isAddrInUse({ code: 'ECONNREFUSED' }), false);
    assert.equal(isAddrInUse(null), false);
  });
});

describe('acquireInstanceLock', () => {
  it('allows one holder and refuses a second live pid', () => {
    const lockDir = mkdtempSync(join(tmpdir(), 'gwen-lock-'));
    const alive = new Set([11, 22]);
    const first = acquireInstanceLock('gwen-backend', {
      lockDir,
      pid: 11,
      isAlive: (pid) => alive.has(pid),
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(readLockPid(first.path), 11);

    const second = acquireInstanceLock('gwen-backend', {
      lockDir,
      pid: 22,
      isAlive: (pid) => alive.has(pid),
    });
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.equal(second.reason, 'already_running');
    assert.equal(second.pid, 11);

    first.release();
    const after = acquireInstanceLock('gwen-backend', {
      lockDir,
      pid: 22,
      isAlive: (pid) => alive.has(pid),
    });
    assert.equal(after.ok, true);
    if (after.ok) after.release();
  });

  it('steals a lock whose pid is dead', () => {
    const lockDir = mkdtempSync(join(tmpdir(), 'gwen-lock-'));
    const path = lockFilePath('gwen-outbox-worker', lockDir);
    writeFileSync(path, '999999\n');
    const stolen = acquireInstanceLock('gwen-outbox-worker', {
      lockDir,
      pid: 33,
      isAlive: () => false,
    });
    assert.equal(stolen.ok, true);
    if (!stolen.ok) return;
    assert.equal(readLockPid(stolen.path), 33);
    stolen.release();
    assert.equal(readLockPid(stolen.path), null);
  });
});

describe('duplicateInstanceMessage', () => {
  it('does not dump a stack and names the existing listener', () => {
    const text = duplicateInstanceMessage('gwen-backend', {
      pid: 12,
      origin: 'http://127.0.0.1:3000',
    });
    assert.match(text, /already running/);
    assert.match(text, /127\.0\.0\.1:3000/);
    assert.equal(text.includes('EADDRINUSE'), false);
  });
});

describe('probeGwenHealth', () => {
  it('returns false when nothing is listening', async () => {
    const ok = await probeGwenHealth('http://127.0.0.1:1', 200);
    assert.equal(ok, false);
  });
});
