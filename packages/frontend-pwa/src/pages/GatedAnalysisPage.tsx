import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Progress,
  Row,
  Space,
  Statistic,
  Switch,
  Tag,
  Typography,
} from 'antd';
import type { GatesDashboard, SessionMe, WorkstationHealth } from '@gwen/shared';
import { fetchGatesDashboard, fetchSessionMe, fetchTrainingUnverified, fetchWorkstationHealth } from '../api.js';

const { Text, Title } = Typography;

const POLL_MS = 10_000;

function formatFetchedAt(value: Date | null): string {
  if (!value) return '';
  return value.toISOString().slice(11, 19) + ' UTC';
}

export function GatedAnalysisPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<GatesDashboard | null>(null);
  const [me, setMe] = useState<SessionMe | null>(null);
  const [health, setHealth] = useState<WorkstationHealth | null>(null);
  const [unverifiedFromQueue, setUnverifiedFromQueue] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [gates, unverified, session, live] = await Promise.all([
        fetchGatesDashboard(),
        fetchTrainingUnverified().catch(() => null),
        fetchSessionMe().catch(() => null),
        fetchWorkstationHealth().catch(() => null),
      ]);
      setData(gates);
      setUnverifiedFromQueue(unverified ? unverified.length : null);
      setMe(session);
      setHealth(live);
      setFetchedAt(new Date());
      setError(null);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Load failed');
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

  if (error) {
    return <Alert type="error" showIcon message={error} />;
  }

  if (!data) {
    return <Card loading={loading} />;
  }

  const { distillation, weakAi, integrity, queueMetrics } = data;
  const minSamples = distillation.minTrainingSamples;
  const progressPct = Math.min(100, Math.round((distillation.verifiedSamples / minSamples) * 100));
  const remaining = Math.max(0, minSamples - distillation.verifiedSamples);
  const unverifiedCount = unverifiedFromQueue ?? distillation.unverifiedQueue;
  const accuracyLabel =
    weakAi.shadowAccuracy === null
      ? 'No labelled shadow rows yet'
      : `${(weakAi.shadowAccuracy * 100).toFixed(1)}%`;
  const labelledPct =
    weakAi.shadowSamplesRequired > 0
      ? Math.min(100, Math.round((weakAi.shadowLabelled / weakAi.shadowSamplesRequired) * 100))
      : 0;
  const tierColor =
    distillation.modelTier === 'distilled'
      ? 'green'
      : distillation.modelTier === 'mixed'
        ? 'blue'
        : 'gold';

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Title level={4} style={{ marginBottom: 0 }}>
        Gated analysis dashboard
      </Title>
      <Alert
        type="info"
        showIcon
        message="Counts come from Postgres and env.ts. This page cannot enable Weak-AI or skip HITL."
        description={
          fetchedAt
            ? `Live poll every ${POLL_MS / 1000}s. Last refresh ${formatFetchedAt(fetchedAt)}.`
            : undefined
        }
      />

      <Card title="Account id (W16)">
        {me ? (
          <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
            <Descriptions.Item label="User id">
              <Text copyable>{me.userId}</Text>
            </Descriptions.Item>
            <Descriptions.Item label="Email">{me.email}</Descriptions.Item>
            <Descriptions.Item label="Role">
              <Tag>{me.role}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Telegram from.id">
              {me.telegramUserId ?? 'Unlinked — use Link Telegram in the header'}
            </Descriptions.Item>
          </Descriptions>
        ) : (
          <Text type="secondary">Could not load GET /api/auth/me.</Text>
        )}
        <Alert
          type="info"
          showIcon
          style={{ marginTop: 12 }}
          message="New clerk or admin rows are seeded, not invented in this PWA."
          description="Run db:seed-admin (argon2id). Then the person signs in on LoginCard and binds Telegram from.id. There is no PIN and no X-Gwen-Role header."
        />
      </Card>

      <Card title="Connect the workstation">
        {health ? (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <Space wrap>
              <Tag color={health.status === 'ok' ? 'green' : 'orange'}>API {health.status}</Tag>
              <Tag color={health.postgres.ok ? 'green' : 'red'}>Postgres</Tag>
              <Tag color={health.redis.ok ? 'green' : 'red'}>Redis</Tag>
              <Tag color={health.vector.ok ? 'green' : 'red'}>pgvector</Tag>
              <Tag color={health.migrationsCurrent ? 'green' : 'red'}>Migrations</Tag>
              <Tag color={health.telegramDispatchReady ? 'green' : 'orange'}>Telegram dispatch</Tag>
              <Tag color={health.telegramWebhookReady ? 'green' : 'orange'}>Telegram webhook</Tag>
              <Tag color={health.ollama.ok ? 'green' : 'orange'}>Ollama</Tag>
              <Tag color={health.whisper.ok ? 'green' : 'orange'}>Whisper files</Tag>
              <Tag color={health.onnx.ok ? 'green' : 'orange'}>ONNX files</Tag>
              <Tag color={health.readonly.skipped ? 'default' : health.readonly.ok ? 'green' : 'red'}>
                {health.readonly.skipped ? 'Grey skipped' : 'gwen_readonly'}
              </Tag>
              {health.unalertedDeadLetters > 0 ? (
                <Tag color="red">{health.unalertedDeadLetters} unalerted dead letters</Tag>
              ) : (
                <Tag>Dead letters clear</Tag>
              )}
            </Space>
            <Space wrap>
              <Text>P1 queue depth {health.p1QueueDepth}</Text>
              <Text>P2 queue depth {health.p2QueueDepth}</Text>
              <Text>
                GPU affinity {health.affinity.gpuSlots} slot
                {health.affinity.loadedModel ? ` · loaded ${health.affinity.loadedModel}` : ' · idle'}
                {` · ${health.affinity.waiting} waiting · ${health.affinity.swaps} swaps / ${health.affinity.jobs} jobs`}
              </Text>
              <Text type="secondary">clock skew {health.clockSkewMs} ms</Text>
            </Space>
          </Space>
        ) : (
          <Text type="secondary">/health did not respond. Is Fastify on :3000?</Text>
        )}
        <Row gutter={[16, 8]} style={{ marginTop: 12 }}>
          <Col xs={12} md={6}>
            <Statistic
              title="P1 p50 / p95"
              value={`${queueMetrics.p1.p50Ms} / ${queueMetrics.p1.p95Ms} ms`}
            />
          </Col>
          <Col xs={12} md={6}>
            <Statistic
              title="P2 p50 / p95"
              value={`${queueMetrics.p2.p50Ms} / ${queueMetrics.p2.p95Ms} ms`}
            />
          </Col>
          <Col xs={12} md={6}>
            <Statistic title="Model swaps / jobs" value={`${queueMetrics.swaps} / ${queueMetrics.jobs}`} />
          </Col>
          <Col xs={12} md={6}>
            <Statistic title="Swaps per job" value={queueMetrics.swapsPerJob} precision={2} />
          </Col>
        </Row>
        <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
          Rolling last {queueMetrics.sampleCount}/{queueMetrics.windowCap} jobs this process. If
          swaps exceed jobs the affinity window is too small. Admin GET /api/observability/metrics
          has the samples. This page cannot flip WEAK_AI_ENABLED or TEMPLATE_MATCHING_ENABLED.
        </Text>
        {health?.telegramDispatchBlocker ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 12 }}
            message={health.telegramDispatchBlocker}
          />
        ) : null}
        {health?.ollama.blocker ? (
          <Alert type="warning" showIcon style={{ marginTop: 12 }} message={health.ollama.blocker} />
        ) : null}
        {health?.whisper.blocker ? (
          <Alert type="warning" showIcon style={{ marginTop: 12 }} message={health.whisper.blocker} />
        ) : null}
        {health?.onnx.blocker && !health.onnx.ok ? (
          <Alert type="info" showIcon style={{ marginTop: 12 }} message={health.onnx.blocker} />
        ) : null}
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          WhatsApp QR lives on Policies (W3). Tally writes stay on Ledger Sync Batch / Download XML
          (W2). This page never posts a voucher.
        </Text>
      </Card>

      <Card title="Pinned AI models (env.ts)">
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="Tags are pinned in .env. This page cannot swap them."
          description="A PWA write would skip the W8 eval gate and can load two large models into 12GB. Change MODEL_* then restart Fastify / the Stacy worker. Promote only after scripts/eval_adapter.py."
        />
        <Space wrap>
          <Tag color={tierColor}>tier {distillation.modelTier}</Tag>
          <Tag>router {distillation.modelRouter}</Tag>
          <Tag>vision {distillation.modelVision}</Tag>
          <Tag>coder {distillation.modelCoder}</Tag>
          <Tag>jarvis {distillation.modelReasoning}</Tag>
          <Tag>router SLM {distillation.modelRouterSlm}</Tag>
          <Tag>vision SLM {distillation.modelVisionSlm}</Tag>
          <Tag>ferb SLM {distillation.modelLangSlm}</Tag>
        </Space>
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          Ollama: {data.runtime.ollamaBaseUrl}. PWA origin: {data.runtime.pwaOrigin}. GPU slots{' '}
          {data.runtime.gpuSlots} (OLLAMA_MAX_LOADED_MODELS={data.runtime.ollamaMaxLoadedModels}). Affinity
          window {data.runtime.modelAffinityMaxWaitMs} ms. This page cannot raise concurrency.
        </Text>
      </Card>

      <Card title="Data folders (env.ts)">
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="Paths come from env.ts. The PWA does not move folders or rewrite originals."
          description="uploads/documents keeps camera originals. WhatsApp auth is never under uploads/. ONNX and whisper.cpp stay vendored. Changing a path means editing .env and restarting — not a browser save."
        />
        <Descriptions size="small" column={1} bordered>
          <Descriptions.Item label="Documents">{data.runtime.mediaStoragePath}</Descriptions.Item>
          <Descriptions.Item label="WhatsApp auth">{data.runtime.whatsappAuthDir}</Descriptions.Item>
          <Descriptions.Item label="ONNX MiniLM">{data.runtime.onnxModelPath}</Descriptions.Item>
          <Descriptions.Item label="whisper.cpp">{data.runtime.whisperBinPath}</Descriptions.Item>
          <Descriptions.Item label="Whisper model">{data.runtime.whisperModelPath}</Descriptions.Item>
          <Descriptions.Item label="Golden set">{distillation.goldenSet.path}</Descriptions.Item>
          <Descriptions.Item label="Tally peer">
            {data.runtime.tallyPeer}
            {data.runtime.tallySyncEnabled ? ' (flag on — export is still W2 manual)' : ' (W2 manual only)'}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card title="1. Distillation pipeline (W8 / W15)" loading={loading && !data}>
        <Text>
          Verified samples toward MIN_TRAINING_SAMPLES = {minSamples}: {distillation.verifiedSamples}{' '}
          / {minSamples}
          {remaining > 0 ? ` (${remaining} remaining)` : ' — floor met'}
        </Text>
        <Progress
          percent={progressPct}
          status={distillation.verifiedSamples >= minSamples ? 'success' : 'active'}
          style={{ marginTop: 8 }}
        />
        <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
          <Col xs={24} sm={8}>
            <Statistic
              title="Unverified queue (GET /api/training/unverified)"
              value={unverifiedCount}
            />
            {unverifiedFromQueue !== null && unverifiedFromQueue !== distillation.unverifiedQueue ? (
              <Text type="secondary">Gates count: {distillation.unverifiedQueue}</Text>
            ) : null}
          </Col>
          <Col xs={24} sm={8}>
            <Statistic
              title="Golden set"
              value={
                distillation.goldenSet.loaded
                  ? `${distillation.goldenSet.caseCount} / ${distillation.goldenSet.minCases}`
                  : 'Not on disk'
              }
            />
            <Space wrap style={{ marginTop: 8 }}>
              {distillation.goldenSet.loaded ? (
                <>
                  {distillation.goldenSet.fixture ? <Tag>fixture — cannot promote</Tag> : null}
                  {distillation.goldenSet.promoteReady ? (
                    <Tag color="green">frozen — eval may promote</Tag>
                  ) : (
                    <Tag>not promote-ready</Tag>
                  )}
                </>
              ) : null}
            </Space>
          </Col>
          <Col xs={24} sm={8}>
            <Space direction="vertical" size={0}>
              <Text type="secondary">Model tier</Text>
              <Tag color={tierColor}>{distillation.modelTier}</Tag>
            </Space>
          </Col>
        </Row>
        <Space wrap style={{ marginTop: 12 }}>
          <Text>Active tags:</Text>
          <Tag color={tierColor}>
            {distillation.modelTier === 'bootstrap' ? 'bootstrap (serial 14B)' : distillation.modelTier}
          </Tag>
          <Tag>router {distillation.modelRouter}</Tag>
          <Tag>vision {distillation.modelVision}</Tag>
        </Space>
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          Golden set path: {distillation.goldenSet.path}
          {distillation.goldenSet.loaded
            ? distillation.goldenSet.promoteReady
              ? ' — frozen. Promote only after scripts/eval_adapter.py (this page cannot run it).'
              : ` — ${distillation.goldenSet.blockers[0] ?? 'not promote-ready'}. --check may still pass on fixtures.`
            : ' — W8 eval cannot run until data/golden_set.jsonl exists. Copy the example only as a fixture stub.'}
        </Text>
        {distillation.goldenSet.loaded && distillation.goldenSet.blockers.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 12 }}
            message="Golden set cannot record MODEL_PROMOTED yet"
            description={distillation.goldenSet.blockers.join(' ')}
          />
        ) : null}
        <Button style={{ marginTop: 16 }} onClick={() => navigate('/training-review')}>
          Open dual-key training queue
        </Button>
      </Card>

      <Card title="2. Weak-AI shadow mode (W14)">
        <Row gutter={[16, 16]}>
          <Col xs={24} md={12}>
            <Statistic title="ONNX intent accuracy (labelled shadow)" value={accuracyLabel} />
            <Text type="secondary">
              Floor {Math.round(weakAi.minConfidence * 100)}% and {weakAi.shadowSamplesRequired}{' '}
              labelled rows. Correct {weakAi.shadowCorrect} / labelled {weakAi.shadowLabelled} /
              total {weakAi.shadowTotal}.
            </Text>
            <Progress
              percent={labelledPct}
              status={weakAi.shadowEvidenceMeetsGate ? 'success' : 'active'}
              style={{ marginTop: 8 }}
            />
            <div style={{ marginTop: 8 }}>
              {weakAi.shadowEvidenceMeetsGate ? (
                <Tag color="green">SHADOW GATE MET — still off until env changes</Tag>
              ) : (
                <Tag>NOT READY</Tag>
              )}
            </div>
          </Col>
          <Col xs={24} md={12}>
            <Space direction="vertical">
              <Space>
                <Text>WEAK_AI_ENABLED</Text>
                <Switch checked={weakAi.enabled} disabled />
              </Space>
              <Space>
                <Text>TEMPLATE_MATCHING_ENABLED</Text>
                <Switch checked={weakAi.templateMatchingEnabled} disabled />
              </Space>
              <Text type="secondary">
                Layout templates stored: {weakAi.layoutTemplateCount} (active{' '}
                {weakAi.layoutTemplatesActive}). They aim Stark or confirm a PDF text
                layer — they never skip Ben, the Rs 0.50 gate, or HITL. Enable in env after
                shadow evidence — never from this switch.
              </Text>
            </Space>
          </Col>
        </Row>
      </Card>

      <Card title="3. Compliance &amp; arithmetic integrity">
        <Row gutter={[16, 16]}>
          <Col xs={12} md={8}>
            <Statistic title="Staged invoices" value={integrity.stagedInvoices} />
          </Col>
          <Col xs={12} md={8}>
            <Statistic title="Pending HITL" value={integrity.pendingInvoices} />
          </Col>
          <Col xs={12} md={8}>
            <Statistic title="UNKNOWN tax type" value={integrity.unknownTaxType} />
          </Col>
          <Col xs={12} md={8}>
            <Statistic title="Intake failures (audit)" value={integrity.intakeFailures} />
          </Col>
          <Col xs={12} md={8}>
            <Statistic title="Zero-tax HITL flags" value={integrity.zeroTaxBlocked} />
          </Col>
        </Row>
        <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          UNKNOWN GSTIN never defaults to intra-state. Zero tax on a TAX_INVOICE is HITL; a Bill
          of Supply is read off the page, not inferred from a ₹0.50 pass.
        </Text>
      </Card>
    </Space>
  );
}
