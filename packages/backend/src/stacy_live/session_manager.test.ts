import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  liveQrPngPath,
  resetStacySessionForTests,
  StacySessionManager,
} from './session_manager.js';

let tmpAuth: string;

describe('StacySessionManager live lifecycle', () => {
  before(async () => {
    tmpAuth = await mkdtemp(path.join(os.tmpdir(), 'gwen-stacy-auth-'));
    await resetStacySessionForTests(tmpAuth);
  });

  after(async () => {
    await resetStacySessionForTests(null);
    await rm(tmpAuth, { recursive: true, force: true });
  });

  it('starts DISCONNECTED with no QR', async () => {
    await resetStacySessionForTests(tmpAuth);
    const status = await StacySessionManager.getStatus();
    assert.equal(status.state, 'DISCONNECTED');
    assert.equal(status.qrAvailable, false);
    assert.equal(await StacySessionManager.getQr(), null);
    assert.equal(path.basename(status.authDir), path.basename(tmpAuth));
  });

  it('emits CONNECTING then QR_READY with a data-URL for web pairing', async () => {
    await resetStacySessionForTests(tmpAuth);
    const connecting = await StacySessionManager.applyConnectionUpdate({ connection: 'connecting' });
    assert.equal(connecting.state, 'CONNECTING');

    const qrReady = await StacySessionManager.applyConnectionUpdate({ qr: '2@gwen-pairing-test' });
    assert.equal(qrReady.state, 'QR_READY');
    assert.equal(qrReady.qrAvailable, true);
    assert.ok(qrReady.lastQrAt);

    const qr = await StacySessionManager.getQr();
    assert.ok(qr);
    assert.equal(qr.state, 'QR_READY');
    assert.match(qr.dataUrl, /^data:image\/png;base64,/);
    assert.ok(liveQrPngPath(tmpAuth).endsWith('live_qr.png'));
  });

  it('clears the QR when CONNECTED and returns DISCONNECTED on close', async () => {
    await resetStacySessionForTests(tmpAuth);
    await StacySessionManager.applyConnectionUpdate({ qr: '2@gwen-pairing-test' });
    const open = await StacySessionManager.applyConnectionUpdate({ connection: 'open' });
    assert.equal(open.state, 'CONNECTED');
    assert.equal(open.qrAvailable, false);
    assert.ok(open.lastOpenAt);
    assert.equal(await StacySessionManager.getQr(), null);

    const closed = await StacySessionManager.applyConnectionUpdate({ connection: 'close' });
    assert.equal(closed.state, 'DISCONNECTED');
  });
});
