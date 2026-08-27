import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  Col,
  Progress,
  Row,
  Space,
  Steps,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import {
  CameraOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  LeftOutlined,
  RightOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import type { IngestJobStatus, IngestTraceStep } from '@gwen/shared';
import { API_BASE, authHeaders, fetchIngestJob } from '../api.js';

const { Text, Title } = Typography;

const BROWSE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,.pdf,.xlsx,.csv';

const CSV_PREVIEW_CHARS = 32_768;

type BrowseKind = 'image' | 'pdf' | 'csv' | 'xlsx' | 'other';

type QueuedDoc = {
  localId: string;
  name: string;
  kind: BrowseKind;
  previewUrl: string | null;
  csvPreview: string | null;
  jobId: string | null;
  uploadPercent: number;
  uploadError: string | null;
  uploading: boolean;
};

interface CameraScannerProps {
  onUploadSuccess?: (intakeJobId: string) => void;
}

function classifyFile(file: File): BrowseKind {
  if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(file.name)) return 'image';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type === 'text/csv' || /\.csv$/i.test(file.name)) return 'csv';
  if (
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    /\.xlsx$/i.test(file.name)
  ) {
    return 'xlsx';
  }
  return 'other';
}

function kindIcon(kind: BrowseKind) {
  if (kind === 'pdf') return <FilePdfOutlined />;
  if (kind === 'xlsx') return <FileExcelOutlined />;
  if (kind === 'csv') return <FileTextOutlined />;
  return <UploadOutlined />;
}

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

type PipelineKey = 'mime' | 'extract' | 'ben' | 'persist';

function pipelineStatus(
  status: IngestJobStatus | null,
  key: PipelineKey,
): IngestTraceStep['status'] {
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

function IngestStatusCard({ jobId, fileName }: { jobId: string; fileName: string }) {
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

  return (
    <Card
      size="small"
      title={`Intake ${fileName}`}
      extra={
        status?.lane ? <Tag color="blue">{status.lane.replace('_', ' ')}</Tag> : <Tag>waiting</Tag>
      }
    >
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        Job {jobId}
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
      <Button
        type="primary"
        style={{ marginTop: 12 }}
        disabled={!status?.invoiceId}
        onClick={() => status?.invoiceId && navigate(`/invoices/${status.invoiceId}`)}
      >
        View staged invoice
      </Button>
    </Card>
  );
}

async function readCsvPreview(file: File): Promise<string> {
  const text = await file.text();
  if (text.length <= CSV_PREVIEW_CHARS) return text;
  return `${text.slice(0, CSV_PREVIEW_CHARS)}\n… truncated preview. The server parses the original file.`;
}

function uploadDocument(file: File, onProgress: (percent: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('document', file);
    formData.append('source', 'pwa');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/invoices/upload`);
    const headers = authHeaders();
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText) as { intakeJobId?: string; error?: string };
        if (xhr.status < 200 || xhr.status >= 300) {
          throw new Error(data.error || 'Failed to upload document');
        }
        if (!data.intakeJobId) throw new Error('Upload queued without an intake job id');
        resolve(data.intakeJobId);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Upload failed'));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Upload failed. Is the Fastify API running on 127.0.0.1:3000?'));
    };

    xhr.send(formData);
  });
}

export function CameraScanner({ onUploadSuccess }: CameraScannerProps) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const browseInputRef = useRef<HTMLInputElement>(null);
  const previewUrlsRef = useRef<string[]>([]);
  const [docs, setDocs] = useState<QueuedDoc[]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const enqueueFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const created: QueuedDoc[] = [];
    for (const file of files) {
      const kind = classifyFile(file);
      const previewUrl = kind === 'image' || kind === 'pdf' ? URL.createObjectURL(file) : null;
      if (previewUrl) previewUrlsRef.current.push(previewUrl);
      let csvPreview: string | null = null;
      if (kind === 'csv') {
        try {
          csvPreview = await readCsvPreview(file);
        } catch {
          csvPreview = null;
        }
      }
      created.push({
        localId: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        kind,
        previewUrl,
        csvPreview,
        jobId: null,
        uploadPercent: 0,
        uploadError: null,
        uploading: false,
      });
    }

    const startIndex = docs.length;
    setDocs((prev) => [...prev, ...created]);
    setIndex(startIndex);

    setBusy(true);
    let queued = 0;
    try {
      for (let i = 0; i < created.length; i += 1) {
        const slot = created[i];
        const file = files[i];
        setDocs((prev) =>
          prev.map((doc) =>
            doc.localId === slot.localId ? { ...doc, uploading: true, uploadPercent: 0 } : doc,
          ),
        );
        try {
          const jobId = await uploadDocument(file, (percent) => {
            setDocs((prev) =>
              prev.map((doc) => (doc.localId === slot.localId ? { ...doc, uploadPercent: percent } : doc)),
            );
          });
          queued += 1;
          setDocs((prev) =>
            prev.map((doc) =>
              doc.localId === slot.localId
                ? { ...doc, jobId, uploading: false, uploadPercent: 100, uploadError: null }
                : doc,
            ),
          );
          onUploadSuccess?.(jobId);
        } catch (err) {
          const detail = err instanceof Error ? err.message : 'Upload failed';
          setDocs((prev) =>
            prev.map((doc) =>
              doc.localId === slot.localId ? { ...doc, uploading: false, uploadError: detail } : doc,
            ),
          );
          message.error(`${slot.name}: ${detail}`);
        }
      }
      if (queued > 1) {
        message.success(
          `Queued ${queued} files on P2. Each file is its own intake job. Multi-page PDFs stay one file.`,
        );
      } else if (queued === 1) {
        message.success('Queued on P2. MIME routing and Ben recompute run on the server.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCameraCapture = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void enqueueFiles([file]);
  };

  const handleBrowse = (event: ChangeEvent<HTMLInputElement>) => {
    const list = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    void enqueueFiles(list);
  };

  const current = docs[index] ?? null;
  const canPrev = index > 0;
  const canNext = index < docs.length - 1;
  const jobs = docs.filter((doc): doc is QueuedDoc & { jobId: string } => Boolean(doc.jobId));

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card>
        <Title level={4}>Upload document</Title>
        <Text type="secondary">
          Camera photos, multi-page PDFs, xlsx, csv, and several images at once. The original file
          is stored; the server picks CPU vs vision from magic bytes, not the file extension. Each
          file is one W1 job — a PDF is not split in the browser.
        </Text>

        <div style={{ margin: '24px 0' }}>
          {current?.kind === 'image' && current.previewUrl ? (
            <img
              src={current.previewUrl}
              alt={current.name}
              style={{ width: '100%', maxHeight: 300, objectFit: 'contain', borderRadius: 8 }}
            />
          ) : current?.kind === 'pdf' && current.previewUrl ? (
            <embed
              src={current.previewUrl}
              type="application/pdf"
              title={current.name}
              style={{ width: '100%', height: 320, borderRadius: 8, border: '1px solid #f0f0f0' }}
            />
          ) : current?.kind === 'csv' && current.csvPreview ? (
            <pre
              style={{
                maxHeight: 240,
                overflow: 'auto',
                background: '#fafafa',
                padding: 12,
                borderRadius: 8,
                fontSize: 12,
              }}
            >
              {current.csvPreview}
            </pre>
          ) : (
            <div
              style={{
                height: 140,
                background: '#f5f5f5',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 8,
                border: '2px dashed #d9d9d9',
                padding: 16,
                textAlign: 'center',
              }}
            >
              <Space direction="vertical">
                {current ? kindIcon(current.kind) : <CameraOutlined style={{ fontSize: 32, color: '#bfbfbf' }} />}
                <Text type="secondary">
                  {current
                    ? current.kind === 'xlsx'
                      ? `${current.name} — spreadsheet preview is server-side (exceljs). Grey does not open workbooks.`
                      : current.name
                    : 'No file selected yet'}
                </Text>
              </Space>
            </div>
          )}
        </div>

        {docs.length > 0 ? (
          <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 12 }} wrap>
            <Button icon={<LeftOutlined />} disabled={!canPrev} onClick={() => setIndex((n) => Math.max(0, n - 1))}>
              Previous file
            </Button>
            <Text>
              {index + 1} / {docs.length}
              {current ? ` — ${current.name}` : ''}
            </Text>
            <Button
              icon={<RightOutlined />}
              disabled={!canNext}
              onClick={() => setIndex((n) => Math.min(docs.length - 1, n + 1))}
            >
              Next file
            </Button>
          </Space>
        ) : null}

        {current?.uploading ? <Progress percent={current.uploadPercent} status="active" /> : null}
        {current?.uploadError ? (
          <Alert type="error" showIcon message={current.uploadError} style={{ marginBottom: 12 }} />
        ) : null}

        <input
          type="file"
          accept="image/*"
          capture="environment"
          ref={cameraInputRef}
          style={{ display: 'none' }}
          onChange={handleCameraCapture}
        />
        <input
          type="file"
          accept={BROWSE_ACCEPT}
          multiple
          ref={browseInputRef}
          style={{ display: 'none' }}
          onChange={handleBrowse}
        />

        <Space direction="vertical" style={{ width: '100%' }}>
          <Button
            type="primary"
            icon={<CameraOutlined />}
            size="large"
            block
            loading={busy}
            onClick={() => cameraInputRef.current?.click()}
          >
            {busy ? 'Uploading…' : 'Take photo with camera'}
          </Button>
          <Button
            icon={<UploadOutlined />}
            size="large"
            block
            loading={busy}
            onClick={() => browseInputRef.current?.click()}
          >
            Browse images, PDF, xlsx, or csv
          </Button>
        </Space>
      </Card>

      {jobs.length ? (
        <Row gutter={[16, 16]}>
          {jobs.map((doc) => (
            <Col xs={24} key={doc.localId}>
              <IngestStatusCard jobId={doc.jobId} fileName={doc.name} />
            </Col>
          ))}
        </Row>
      ) : null}
    </Space>
  );
}
