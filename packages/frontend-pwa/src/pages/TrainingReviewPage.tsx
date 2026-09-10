import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Col,
  Empty,
  Image,
  Row,
  Space,
  Table,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { formatInr, type TrainingUnverifiedRow } from '@gwen/shared';
import {
  fetchSessionMe,
  fetchTrainingUnverified,
  mediaUrl,
  sessionUserId,
  verifyTrainingRow,
} from '../api.js';

const { Text, Title } = Typography;

type FieldChange = { old: unknown; new: unknown };

function isFieldChange(value: unknown): value is FieldChange {
  if (value === null || typeof value !== 'object') return false;
  return 'old' in value && 'new' in value;
}

function looksLikeAmount(field: string): boolean {
  return /amount|total|price|gst|cgst|sgst|igst/i.test(field);
}

function formatDiffValue(field: string, value: unknown): string {
  if (typeof value === 'number' && looksLikeAmount(field)) return formatInr(value);
  if (value && typeof value === 'object' && 'value' in value) {
    return formatDiffValue(field, (value as { value: unknown }).value);
  }
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function humanField(field: string): string {
  return field.replace(/([A-Z])/g, ' $1').replace(/^./, (ch) => ch.toUpperCase());
}

function parseDiffs(raw: unknown): Array<{ field: string; old: unknown; next: unknown }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).map(([field, change]) => {
    if (isFieldChange(change)) return { field, old: change.old, next: change.new };
    return { field, old: '—', next: change };
  });
}

function formatEditedAt(value: Date | string): string {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toISOString().slice(0, 19).replace('T', ' ');
}

export function TrainingReviewPage() {
  const { notification, message } = AntdApp.useApp();
  const [rows, setRows] = useState<TrainingUnverifiedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<TrainingUnverifiedRow | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(() => sessionUserId());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [data, me] = await Promise.all([
        fetchTrainingUnverified(),
        fetchSessionMe().catch(() => null),
      ]);
      if (me) setViewerId(me.userId);
      setRows(data);
      setSelected((current) => data.find((row) => row.id === current?.id) ?? data[0] ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Load failed');
      setRows([]);
      setSelected(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleApproveForTraining = async (id: string) => {
    setVerifying(true);
    try {
      await verifyTrainingRow(id);
      message.success('Row verified for training export. It now counts toward the 200-sample gate.');
      await load();
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Verify failed';
      notification.error({
        message: 'Training verify refused',
        description: detail,
        duration: 8,
      });
      message.error(detail);
    } finally {
      setVerifying(false);
    }
  };

  const handleRejectCorrection = () => {
    notification.warning({
      message: 'Correction kept as evidence',
      description:
        'POST /api/training/:id/verify only promotes a row. Rejecting here does not call verify, does not delete the pair, and does not count it toward MIN_TRAINING_SAMPLES.',
      duration: 8,
    });
  };

  const columns: ColumnsType<TrainingUnverifiedRow> = [
    {
      title: 'Edited',
      dataIndex: 'createdAt',
      render: (value: Date | string) => formatEditedAt(value),
    },
    {
      title: 'Invoice',
      dataIndex: 'invoiceId',
      render: (value: string) => <Text code>{value.slice(0, 8)}</Text>,
    },
    {
      title: 'Editor',
      key: 'editor',
      render: (_, row) => row.editedByEmail,
    },
  ];

  if (loadError) {
    return <Alert type="error" showIcon message={loadError} />;
  }

  if (!loading && rows.length === 0) {
    return (
      <Empty description="No unverified correction rows. Human edits before Approve appear here. They never count toward distillation until a second admin verifies." />
    );
  }

  const diffs = selected ? parseDiffs(selected.fieldDifferences) : [];
  const isSelfEdit = Boolean(selected && viewerId && selected.editedByUserId === viewerId);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Title level={4} style={{ marginBottom: 0 }}>
        Pending training verification (dual-key gate)
      </Title>
      <Alert
        type="info"
        showIcon
        message="verified_by must differ from edited_by. Self-verification is refused in code, not by hiding this page."
      />
      <Row gutter={[16, 16]}>
        <Col xs={24} md={8}>
          <Table
            size="small"
            rowKey="id"
            loading={loading}
            columns={columns}
            dataSource={rows}
            pagination={false}
            rowClassName={(row) => (row.id === selected?.id ? 'ant-table-row-selected' : '')}
            onRow={(row) => ({
              onClick: () => setSelected(row),
              style: { cursor: 'pointer' },
            })}
          />
        </Col>
        <Col xs={24} md={16}>
          {selected ? (
            <Space direction="vertical" size="middle" style={{ width: '100%' }}>
              <Card title={`Invoice ${selected.invoiceId.slice(0, 8)}…`}>
                <Text>
                  Edited by {selected.editedByName} ({selected.editedByEmail})
                </Text>
              </Card>
              {isSelfEdit ? (
                <Alert
                  type="error"
                  showIcon
                  message="You edited this row"
                  description="Approve for Training will 403. A different admin must verify. Self-verification is refused even for admins."
                />
              ) : null}
              <Card title="Source crop / original">
                <Image src={mediaUrl(selected.imagePath)} alt="Training source" style={{ maxHeight: 320 }} />
              </Card>
              <Card title="Field corrections (old vs new)">
                {diffs.length === 0 ? (
                  <Text type="secondary">No structured field diffs on this row.</Text>
                ) : (
                  <Row gutter={[16, 16]}>
                    <Col xs={24} md={12}>
                      <Card size="small" title="OCR / previous" type="inner">
                        <Space direction="vertical" style={{ width: '100%' }}>
                          {diffs.map((diff) => (
                            <Text key={`old-${diff.field}`}>
                              {humanField(diff.field)}:{' '}
                              <Text delete>{formatDiffValue(diff.field, diff.old)}</Text>
                            </Text>
                          ))}
                        </Space>
                      </Card>
                    </Col>
                    <Col xs={24} md={12}>
                      <Card size="small" title="Human correction" type="inner">
                        <Space direction="vertical" style={{ width: '100%' }}>
                          {diffs.map((diff) => (
                            <Text key={`new-${diff.field}`}>
                              {humanField(diff.field)}:{' '}
                              <Text strong>{formatDiffValue(diff.field, diff.next)}</Text>
                            </Text>
                          ))}
                        </Space>
                      </Card>
                    </Col>
                  </Row>
                )}
                <Space style={{ marginTop: 16 }} wrap>
                  <Button
                    type="primary"
                    loading={verifying}
                    onClick={() => void handleApproveForTraining(selected.id)}
                  >
                    Approve for Training
                  </Button>
                  <Button danger onClick={handleRejectCorrection}>
                    Reject
                  </Button>
                </Space>
                <Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
                  Approve for Training calls POST /api/training/:id/verify. You cannot verify a row
                  you edited.
                </Text>
              </Card>
            </Space>
          ) : null}
        </Col>
      </Row>
    </Space>
  );
}
