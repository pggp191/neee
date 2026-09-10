import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Image, Space, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import type { StacyConnectionState, StacyQr, StacyStatus } from '@gwen/shared';
import { fetchStacyQr, fetchStacyStatus } from '../api.js';

const { Text } = Typography;

const POLL_MS = 4000;

const STATE_COLOR: Record<StacyConnectionState, string> = {
  CONNECTED: 'green',
  QR_READY: 'gold',
  CONNECTING: 'blue',
  DISCONNECTED: 'red',
};

export function StacyConnectCard() {
  const [status, setStatus] = useState<StacyStatus | null>(null);
  const [qr, setQr] = useState<StacyQr | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const next = await fetchStacyStatus();
      setStatus(next);
      if (next.qrAvailable || next.state === 'QR_READY' || next.state === 'CONNECTING') {
        setQr(await fetchStacyQr());
      } else {
        setQr(null);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read WhatsApp session');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const handle = window.setInterval(() => {
      void load(true);
    }, POLL_MS);
    return () => window.clearInterval(handle);
  }, [load]);

  return (
    <Card
      title="Connect WhatsApp (Stacy)"
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void load(false)} loading={loading}>
          Refresh
        </Button>
      }
      style={{ marginBottom: 16 }}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="One Baileys session. Scan here; do not open a second WhatsApp Web."
        description="Auth files stay in WHATSAPP_AUTH_DIR (never under uploads/). Silent socket > 60s sends a fresh QR to Telegram. This card does not send messages and does not change contact policies."
      />
      {error ? (
        <Alert type="warning" showIcon message={error} style={{ marginBottom: 16 }} />
      ) : null}
      {status ? (
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap>
            <Tag color={STATE_COLOR[status.state]}>{status.state}</Tag>
            {status.qrAvailable ? <Tag color="gold">QR available</Tag> : null}
          </Space>
          <Text type="secondary">Auth folder: {status.authDir}</Text>
          {status.lastOpenAt ? <Text type="secondary">Last open: {status.lastOpenAt}</Text> : null}
          {status.silentForMs > 0 ? (
            <Text type="secondary">Silent for {Math.round(status.silentForMs / 1000)}s</Text>
          ) : null}
        </Space>
      ) : null}
      {qr?.dataUrl ? (
        <div style={{ marginTop: 16 }}>
          <Image
            alt="WhatsApp QR for Stacy"
            src={qr.dataUrl}
            width={240}
            preview={false}
          />
          <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
            Generated {qr.generatedAt}. Scan with the phone that should own this workstation session.
          </Text>
        </div>
      ) : status?.state === 'CONNECTED' ? (
        <Text style={{ display: 'block', marginTop: 12 }}>Session is connected. No QR to show.</Text>
      ) : (
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          Start gwen-stacy-whatsapp if the QR never appears. Fastify does not open a second Baileys login.
        </Text>
      )}
    </Card>
  );
}
