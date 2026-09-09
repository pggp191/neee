import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Col,
  List,
  Progress,
  Row,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {
  CameraOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  LeftOutlined,
  RightOutlined,
  SwapOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { API_BASE, authHeaders } from '../api.js';
import { IngestStatusCard } from './IngestStatusCard.js';
import {
  captureStillFile,
  openCameraStream,
  setTrackTorch,
  stopMediaStream,
  trackSupportsTorch,
  type FacingMode,
} from '../utils/camera_capture.js';
import {
  BROWSE_ACCEPT,
  CSV_PREVIEW_CHARS,
  classifyBrowseFile,
  clientIntakeBlockReason,
  formatFileBytes,
  type BrowseKind,
} from '../utils/ingest_accept.js';
import {
  appendIngestTraceSeed,
  readIngestTraceSeeds,
  removeIngestTraceSeed,
  type IngestTraceSeed,
} from '../utils/ingest_trace_store.js';
import {
  deleteUploadDraft,
  draftToFile,
  isLikelyOfflineError,
  listUploadDrafts,
  saveUploadDraft,
  type UploadDraftRecord,
} from '../utils/offline_drafts.js';

const { Text, Title } = Typography;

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
  file: File | null;
  draftId: string | null;
  bytes: number;
};

interface CameraScannerProps {
  seedJobs?: IngestTraceSeed[];
  onUploadSuccess?: (intakeJobId: string) => void;
}

function kindIcon(kind: BrowseKind) {
  if (kind === 'pdf') return <FilePdfOutlined />;
  if (kind === 'xlsx') return <FileExcelOutlined />;
  if (kind === 'csv') return <FileTextOutlined />;
  return <UploadOutlined />;
}

function seedToDoc(seed: IngestTraceSeed): QueuedDoc {
  const kind = classifyBrowseFile(new File([], seed.fileName));
  return {
    localId: `seed-${seed.jobId}`,
    name: seed.fileName,
    kind: 'other',
    previewUrl: null,
    csvPreview: null,
    jobId: seed.jobId,
    uploadPercent: 100,
    uploadError: null,
    uploading: false,
    file: null,
    draftId: null,
    bytes: 0,
  };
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

export function CameraScanner({ seedJobs = [], onUploadSuccess }: CameraScannerProps) {
  const { message } = AntdApp.useApp();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const browseInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewUrlsRef = useRef<string[]>([]);
  const flushDraftsRef = useRef<() => Promise<void>>(async () => {});
  const docsRef = useRef<QueuedDoc[]>([]);
  const [docs, setDocs] = useState<QueuedDoc[]>([]);
  docsRef.current = docs;
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [facing, setFacing] = useState<FacingMode>('environment');
  const [liveOpen, setLiveOpen] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [drafts, setDrafts] = useState<UploadDraftRecord[]>([]);
  const seedJobsRef = useRef(seedJobs);
  seedJobsRef.current = seedJobs;

  const refreshDrafts = async () => {
    try {
      setDrafts(await listUploadDrafts());
    } catch {
      setDrafts([]);
    }
  };

  useEffect(() => {
    const restored = new Map<string, QueuedDoc>();
    for (const seed of [...readIngestTraceSeeds(), ...seedJobsRef.current]) {
      restored.set(seed.jobId, seedToDoc(seed));
    }
    const initial = [...restored.values()];
    if (initial.length > 0) setDocs(initial);
  }, []);

  useEffect(() => {
    void refreshDrafts();
  }, []);

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!liveOpen) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (video && stream) video.srcObject = stream;
  }, [liveOpen]);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) {
        stopMediaStream(streamRef.current);
        streamRef.current = null;
        setLiveOpen(false);
        setTorchOn(false);
        setTorchAvailable(false);
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  const stopLive = () => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    setLiveOpen(false);
    setTorchOn(false);
    setTorchAvailable(false);
  };

  const startLive = async (mode: FacingMode) => {
    stopLive();
    try {
      const stream = await openCameraStream(mode);
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      setTorchAvailable(trackSupportsTorch(track));
      setLiveOpen(true);
      setFacing(mode);
    } catch {
      message.warning('Live camera unavailable. Using the Android capture picker instead.');
      cameraInputRef.current?.click();
    }
  };

  const captureStill = () => {
    const video = videoRef.current;
    if (!video) {
      message.error('Camera is not ready yet.');
      return;
    }
    void captureStillFile(video, streamRef.current)
      .then((file) => enqueueFiles([file]))
      .catch((err: Error) => message.error(err.message));
  };

  const uploadSlot = async (slot: QueuedDoc, file: File): Promise<boolean> => {
    setDocs((prev) =>
      prev.map((doc) =>
        doc.localId === slot.localId
          ? { ...doc, uploading: true, uploadPercent: 0, uploadError: null, file }
          : doc,
      ),
    );
    try {
      if (!navigator.onLine) {
        throw new Error('Offline — scan cached until you reconnect.');
      }
      const jobId = await uploadDocument(file, (percent) => {
        setDocs((prev) =>
          prev.map((doc) => (doc.localId === slot.localId ? { ...doc, uploadPercent: percent } : doc)),
        );
      });
      if (slot.draftId) await deleteUploadDraft(slot.draftId);
      appendIngestTraceSeed({ jobId, fileName: slot.name });
      setDocs((prev) =>
        prev.map((doc) =>
          doc.localId === slot.localId
            ? { ...doc, jobId, uploading: false, uploadPercent: 100, uploadError: null, draftId: null }
            : doc,
        ),
      );
      onUploadSuccess?.(jobId);
      return true;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Upload failed';
      let draftId = slot.draftId;
      if (!draftId && isLikelyOfflineError(err instanceof Error ? err : new Error(detail))) {
        try {
          draftId = await saveUploadDraft(file);
        } catch {
          draftId = null;
        }
      }
      setDocs((prev) =>
        prev.map((doc) =>
          doc.localId === slot.localId
            ? { ...doc, uploading: false, uploadError: detail, draftId }
            : doc,
        ),
      );
      message.error(`${slot.name}: ${detail}`);
      return false;
    }
  };

  const enqueueFiles = async (files: File[], existingDraftId?: string) => {
    if (files.length === 0) return;
    const created: QueuedDoc[] = [];
    const uploadables: File[] = [];
    for (const file of files) {
      const blocked = clientIntakeBlockReason(file);
      if (blocked) {
        message.error(`${file.name}: ${blocked}`);
        continue;
      }
      const kind = classifyBrowseFile(file);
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
        file,
        draftId: existingDraftId ?? null,
        bytes: file.size,
      });
      uploadables.push(file);
    }
    if (created.length === 0) return;

    setDocs((prev) => [...prev, ...created]);
    setIndex(docsRef.current.length);

    setBusy(true);
    let queued = 0;
    try {
      for (let i = 0; i < created.length; i += 1) {
        const ok = await uploadSlot(created[i], uploadables[i]);
        if (ok) queued += 1;
      }
      await refreshDrafts();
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

  const retryDoc = (doc: QueuedDoc) => {
    if (!doc.file) {
      message.warning('This trace was restored without the original bytes. Re-select the file.');
      return;
    }
    setBusy(true);
    void uploadSlot(doc, doc.file)
      .then(() => refreshDrafts())
      .finally(() => setBusy(false));
  };

  const flushDrafts = async () => {
    const pending = await listUploadDrafts();
    if (pending.length === 0) return;
    message.info(`Uploading ${pending.length} cached scan(s)…`);
    for (const draft of pending) {
      await enqueueFiles([draftToFile(draft)], draft.id);
    }
  };
  flushDraftsRef.current = flushDrafts;

  useEffect(() => {
    const onOnline = () => {
      void flushDraftsRef.current();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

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

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const list = event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
    void enqueueFiles(list);
  };

  const handleDropKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      browseInputRef.current?.click();
    }
  };

  const dismissJob = (jobId: string) => {
    removeIngestTraceSeed(jobId);
    setDocs((prev) => prev.filter((doc) => doc.jobId !== jobId));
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
          is stored; Fastify picks CPU vs vision from magic bytes, not the file extension. Each
          file is one W1 job — a PDF is not split in the browser. Do not downscale a photo here.
        </Text>

        {drafts.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 12 }}
            message={`${drafts.length} scan(s) cached offline`}
            description={
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <Text>
                  Connection dropped during capture. Drafts sit in IndexedDB until you reconnect;
                  they still enter W1 on the server. localStorage is only a tiny fallback.
                </Text>
                <List
                  size="small"
                  dataSource={drafts}
                  renderItem={(draft) => (
                    <List.Item
                      actions={[
                        <Button
                          key="drop"
                          size="small"
                          type="link"
                          onClick={() => {
                            void deleteUploadDraft(draft.id).then(() => refreshDrafts());
                          }}
                        >
                          Discard
                        </Button>,
                      ]}
                    >
                      {draft.name} ({formatFileBytes(draft.bytes.byteLength)})
                    </List.Item>
                  )}
                />
              </Space>
            }
            action={
              <Button size="small" onClick={() => void flushDrafts()} loading={busy}>
                Retry now
              </Button>
            }
          />
        ) : null}

        <div
          role="button"
          tabIndex={0}
          aria-label="Drop images, PDF, xlsx, or csv, or press Enter to browse"
          onKeyDown={handleDropKey}
          onDragOver={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          style={{
            margin: '24px 0',
            borderRadius: 8,
            border: dragOver ? '2px solid #1677ff' : '2px dashed #d9d9d9',
            padding: 8,
            background: dragOver ? 'rgba(22,119,255,0.06)' : undefined,
          }}
        >
          {liveOpen ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{ width: '100%', maxHeight: 300, objectFit: 'contain', borderRadius: 8 }}
            />
          ) : current?.kind === 'image' && current.previewUrl ? (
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
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 16,
                textAlign: 'center',
              }}
            >
              <Space direction="vertical">
                {current ? kindIcon(current.kind) : <UploadOutlined style={{ fontSize: 32, color: '#bfbfbf' }} />}
                <Text type="secondary">
                  {current
                    ? current.kind === 'xlsx'
                      ? `${current.name} (${formatFileBytes(current.bytes)}) — spreadsheet preview is server-side (exceljs). Grey does not open workbooks.`
                      : `${current.name}${current.bytes ? ` (${formatFileBytes(current.bytes)})` : ''}`
                    : 'Drop images, PDF, xlsx, or csv here'}
                </Text>
              </Space>
            </div>
          )}
        </div>

        {docs.length > 0 ? (
          <div style={{ display: 'flex', gap: 8, overflowX: 'auto', marginBottom: 12, paddingBottom: 4 }}>
            {docs.map((doc, i) => (
              <button
                key={doc.localId}
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Preview ${doc.name}`}
                style={{
                  width: 64,
                  height: 64,
                  padding: 0,
                  border: i === index ? '2px solid #1677ff' : '1px solid #d9d9d9',
                  borderRadius: 6,
                  overflow: 'hidden',
                  background: '#fff',
                  cursor: 'pointer',
                  flex: '0 0 64px',
                }}
              >
                {doc.kind === 'image' && doc.previewUrl ? (
                  <img src={doc.previewUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  kindIcon(doc.kind)
                )}
              </button>
            ))}
          </div>
        ) : null}

        {docs.length > 0 ? (
          <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 12 }} wrap>
            <Button icon={<LeftOutlined />} disabled={!canPrev} onClick={() => setIndex((n) => Math.max(0, n - 1))}>
              Previous file
            </Button>
            <Text>
              {index + 1} / {docs.length}
              {current ? ` — ${current.name}` : ''}
              {current?.kind && current.kind !== 'other' ? (
                <Tag style={{ marginLeft: 8 }}>{current.kind.toUpperCase()}</Tag>
              ) : null}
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
          <Alert
            type="error"
            showIcon
            message={current.uploadError}
            style={{ marginBottom: 12 }}
            action={
              current.file ? (
                <Button size="small" onClick={() => retryDoc(current)} loading={busy}>
                  Retry upload
                </Button>
              ) : null
            }
          />
        ) : null}

        <input
          type="file"
          accept="image/*"
          capture={facing}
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

        <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 12 }} wrap>
          <Space wrap>
            <Text>Camera</Text>
            <Switch
              checkedChildren="Back"
              unCheckedChildren="Front"
              checked={facing === 'environment'}
              onChange={(checked) => {
                const next: FacingMode = checked ? 'environment' : 'user';
                setFacing(next);
                if (liveOpen) void startLive(next);
              }}
            />
            {torchAvailable ? (
              <Switch
                checkedChildren="Torch"
                unCheckedChildren="Torch"
                checked={torchOn}
                onChange={(checked) => {
                  const track = streamRef.current?.getVideoTracks()[0];
                  if (!track) return;
                  void setTrackTorch(track, checked)
                    .then(() => setTorchOn(checked))
                    .catch(() => message.warning('Torch is not available on this camera.'));
                }}
              />
            ) : null}
          </Space>
          {liveOpen ? (
            <Button icon={<SwapOutlined />} onClick={stopLive}>
              Close live preview
            </Button>
          ) : null}
        </Space>

        <Space direction="vertical" style={{ width: '100%' }}>
          {liveOpen ? (
            <Button type="primary" icon={<CameraOutlined />} size="large" block loading={busy} onClick={captureStill}>
              Capture still (sensor resolution)
            </Button>
          ) : (
            <Button
              type="primary"
              icon={<CameraOutlined />}
              size="large"
              block
              loading={busy}
              onClick={() => void startLive(facing)}
            >
              {busy ? 'Uploading…' : 'Open camera'}
            </Button>
          )}
          <Button
            icon={<UploadOutlined />}
            size="large"
            block
            loading={busy}
            onClick={() => browseInputRef.current?.click()}
          >
            Browse or drop images, PDF, xlsx, or csv
          </Button>
          <Button block loading={busy} onClick={() => cameraInputRef.current?.click()}>
            Android capture picker ({facing === 'environment' ? 'back' : 'front'})
          </Button>
        </Space>
      </Card>

      {jobs.length ? (
        <Row gutter={[16, 16]}>
          {jobs.map((doc) => (
            <Col xs={24} key={doc.jobId}>
              <IngestStatusCard jobId={doc.jobId} fileName={doc.name} onDismiss={dismissJob} />
            </Col>
          ))}
        </Row>
      ) : null}
    </Space>
  );
}
