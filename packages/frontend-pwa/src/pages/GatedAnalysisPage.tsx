import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  Col,
  Progress,
  Row,
  Space,
  Statistic,
  Switch,
  Tag,
  Typography,
} from 'antd';
import type { GatesDashboard } from '@gwen/shared';
import { fetchGatesDashboard, fetchTrainingUnverified } from '../api.js';

const { Text, Title } = Typography;

const POLL_MS = 10_000;

function formatFetchedAt(value: Date | null): string {
  if (!value) return '';
  return value.toISOString().slice(11, 19) + ' UTC';
}

export function GatedAnalysisPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<GatesDashboard | null>(null);
  const [unverifiedFromQueue, setUnverifiedFromQueue] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [gates, unverified] = await Promise.all([
        fetchGatesDashboard(),
        fetchTrainingUnverified().catch(() => null),
      ]);
      setData(gates);
      setUnverifiedFromQueue(unverified ? unverified.length : null);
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

  const { distillation, weakAi, integrity } = data;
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
                  ? `${distillation.goldenSet.caseCount} cases`
                  : 'Not on disk'
              }
            />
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
            ? ''
            : ' — W8 eval cannot run until data/golden_set.jsonl exists.'}
        </Text>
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
                {weakAi.layoutTemplatesActive}). Enable per-intent in env after shadow evidence —
                never from this switch.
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
