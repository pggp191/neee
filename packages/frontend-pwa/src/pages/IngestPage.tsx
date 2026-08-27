import { Space, Typography } from 'antd';
import { CameraScanner } from '../components/CameraScanner.js';

const { Title } = Typography;

export function IngestPage() {
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%', maxWidth: 880, margin: '0 auto' }}>
      <Title level={4} style={{ marginBottom: 0 }}>
        Ingest &amp; live pipeline trace
      </Title>
      <CameraScanner />
    </Space>
  );
}
