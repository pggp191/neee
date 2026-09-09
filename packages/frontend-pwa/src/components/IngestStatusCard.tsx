import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Space, Steps, Tag, Timeline, Typography } from 'antd';
import type { IngestJobStatus, IngestLane, IngestTraceStep } from '@gwen/shared';
import { fetchIngestJob } from '../api.js';
import { removeIngestTraceSeed } from '../utils/ingest_trace_store.js';

const { Text } = Typography;

type PipelineKey = 'mime' | 'extract' | 'ben' | 'persist';

function durationLabel(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function stepColor(status: IngestTraceStep['status']): string {
  if (status === 'pass') return 'green';
  if (status === 'fail') return 'red';
  if (status === 'running') return 'blue';
  return 'gray';
}

function stepTitle(step: IngestTraceStep): string {
  const badge =
    step.status === 'pass'
      ? `PASS — ${durationLabel(step.durationMs)}`
      : step.status === 'fail'
        ? `FAIL — ${durationLabel(step.durationMs)}`
        : step.status === 'running'
          ? 'RUNNING'
          : 'QUEUED';
  return `${step.label}${step.detail ? `: ${step.detail}` : ''}  [${badge}]`;
}

function pipelineStatus(status: IngestJobStatus | null, key: PipelineKey): IngestTraceStep['status'] {
  if (!status) return 'queued';
  const match = status.steps.find((step) => {
    if (key === 'mime') return step.id === 'mime';
    if (key === 'ben') return step.id === 'ben';
    if (key === 'persist') return step.id === 'persist';
    return step.id === 'pdf_inspect' || step.id.startsWith('extract_') || step.id === 'extract_vl';
  });
  if (match) return match.status;
  if (status.state === 'failed') return 'fail';
  if (status.state === 'completed' && key === 'persist') return 'pass';
  return 'queued';
}

function stepsCurrent(status: IngestJobStatus | null): number {
  const order: PipelineKey[] = ['mime', 'extract', 'ben', 'persist'];
  let current = 0;
  for (let i = 0; i < order.length; i += 1) {
    const st = pipelineStatus(status, order[i]);
    if (st === 'pass') current = i + 1;
    else if (st === 'running' || st === 'fail') {
      current = i;
      break;
    }
  }
  if (status?.state === 'completed') return 4;
  return Math.min(current, 3);
}

function stepsStatus(status: IngestJobStatus | null): 'wait' | 'process' | 'finish' | 'error' {
  if (!status) return 'wait';
  if (status.state === 'failed' || status.steps.some((step) => step.status === 'fail')) return 'error';
  if (status.state === 'completed') return 'finish';
  if (status.state === 'active' || status.steps.some((step) => step.status === 'running')) {
    return 'process';
  }
  return 'wait';
}

function laneColor(lane: IngestLane | undefined): string {
  if (lane === 'VISION' || lane === 'PDF_SCAN') return 'purple';
  if (lane === 'PDF_TEXT' || lane === 'XLSX' || lane === 'CSV') return 'cyan';
  return 'default';
}

function laneHint(lane: IngestLane | undefined): string {
  if (lane === 'PDF_TEXT' || lane === 'XLSX' || lane === 'CSV') {
    return 'CPU lane. Overlay boxes are not invented for born-digital files.';
  }
  if (lane === 'PDF_SCAN' || lane === 'VISION') {
    return 'Vision lane. Stark boxes appear on Edit only when the extract includes coordinates.';
  }
  return 'Lane is assigned on the server from magic bytes, not the file extension.';
}

export function IngestStatusCard({
  jobId,
  fileName,
  onDismiss,
}: {
  jobId: string;
  fileName: string;
  onDismiss?: (jobId: string) => void;
}) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<IngestJobStatus | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      try {
        const data = await fetchIngestJob(jobId);
        if (!cancelled) {
          setPollError(null);
          setStatus(data);
        }
        return data.state === 'completed' || data.state === 'failed';
      } catch (err) {
        if (!cancelled) setPollError(err instanceof Error ? err.message : 'Trace poll failed');
        return false;
      }
    };

    void tick();
    const handle = window.setInterval(() => {
      void tick().then((done) => {
        if (done) window.clearInterval(handle);
      });
    }, 800);

    return () => {
      cancelled = true;
      window.clearInterval(handle);
    };
  }, [jobId]);

  const pipelineItems = [
    { title: 'MIME detected', description: 'magic bytes, not the extension' },
    { title: 'Extraction lane', description: 'PDF / xlsx / csv CPU or Stark VL' },
    { title: 'Ben calculation', description: 'line totals, GST split, ₹0.50 gate' },
    { title: 'Staged', description: 'pending invoice + Telegram card' },
  ].map((item, index) => {
    const key: PipelineKey = (['mime', 'extract', 'ben', 'persist'] as const)[index];
    const st = pipelineStatus(status, key);
    const suffix = st === 'queued' ? '' : st === 'pass' ? ' — pass' : st === 'fail' ? ' — fail' : ' — running';
    return {
      title: item.title,
      description: `${item.description}${suffix}`,
    };
  });

  const dismiss = () => {
    removeIngestTraceSeed(jobId);
    onDismiss?.(jobId);
  };

  return (
    <Card
      size="small"
      title={`Intake ${fileName}`}
      extra={
        <Space>
          {status?.lane ? (
            <Tag color={laneColor(status.lane)}>{status.lane.replace('_', ' ')}</Tag>
          ) : (
            <Tag>waiting</Tag>
          )}
          <Button size="small" type="text" onClick={dismiss}>
            Dismiss
          </Button>
        </Space>
      }
    >
      <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
        Job {jobId}
      </Text>
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        {laneHint(status?.lane)}
      </Text>
      {pollError ? (
        <Alert type="warning" showIcon message={pollError} style={{ marginBottom: 12 }} />
      ) : null}
      <Steps
        size="small"
        current={stepsCurrent(status)}
        status={stepsStatus(status)}
        items={pipelineItems}
        style={{ marginBottom: 16 }}
      />
      {status?.steps.length ? (
        <Timeline
          items={status.steps.map((step) => ({
            color: stepColor(step.status),
            children: stepTitle(step),
          }))}
        />
      ) : (
        <Text type="secondary">Queued. Waiting for the P2 worker to start MIME validation.</Text>
      )}
      {status?.error ? (
        <Alert type="error" showIcon message={status.error} style={{ marginTop: 12 }} />
      ) : null}
      {status?.state === 'completed' && status.invoiceId ? (
        <Alert
          type="success"
          showIcon
          style={{ marginTop: 12 }}
          message={`Staged as pending (${status.invoiceId.slice(0, 8)}…). Approve never posts to Tally.`}
        />
      ) : null}
      <Space style={{ marginTop: 12 }} wrap>
        <Button
          type="primary"
          disabled={!status?.invoiceId}
          onClick={() => status?.invoiceId && navigate(`/invoices/${status.invoiceId}`)}
        >
          View staged invoice
        </Button>
      </Space>
    </Card>
  );
}
