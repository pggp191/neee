import { Alert, Space, Tag, Typography } from 'antd';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { CameraScanner } from '../components/CameraScanner.js';
import { parseJobIdsFromSearch } from '../utils/ingest_trace_store.js';

const { Text, Title } = Typography;

const LANE_LEGEND: { label: string; color: string; hint: string }[] = [
  { label: 'PDF_TEXT', color: 'cyan', hint: 'born-digital PDF · cpu' },
  { label: 'PDF_SCAN', color: 'purple', hint: 'raster PDF · Stark' },
  { label: 'XLSX', color: 'cyan', hint: 'exceljs · not Grey' },
  { label: 'CSV', color: 'cyan', hint: 'csv-parse' },
  { label: 'VISION', color: 'purple', hint: 'image · Stark' },
];

export function IngestPage() {
  const { refresh } = useOutletContext<{ refresh: () => Promise<void> }>();
  const [searchParams] = useSearchParams();
  const seedJobs = parseJobIdsFromSearch(searchParams);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%', maxWidth: 880, margin: '0 auto' }}>
      <Title level={4} style={{ marginBottom: 0 }}>
        Ingest &amp; live pipeline trace
      </Title>
      <Text type="secondary">
        Polls <Text code>GET /api/ingest/jobs/:jobId</Text>. Clerks only see their own jobs (Fastify
        403 otherwise). Traces survive a refresh in this tab via sessionStorage. Approve still does
        not export to Tally.
      </Text>
      <Space wrap size={[4, 4]} aria-label="Ingest lane legend">
        {LANE_LEGEND.map((lane) => (
          <Tag key={lane.label} color={lane.color}>
            {lane.label} — {lane.hint}
          </Tag>
        ))}
      </Space>
      <Alert
        type="info"
        showIcon
        message="Server gates, not browser gates"
        description="Page count (PDF_MAX_PAGES, default 20) and MIME are enforced after upload. A 30-page annex is a Telegram escalation, not a silent drop. This page never runs OCR or GST math."
      />
      <CameraScanner seedJobs={seedJobs} onUploadSuccess={() => void refresh()} />
    </Space>
  );
}
