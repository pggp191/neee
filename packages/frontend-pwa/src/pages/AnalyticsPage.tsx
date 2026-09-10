import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Progress,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { FundOutlined, ReloadOutlined } from '@ant-design/icons';
import { formatInr } from '@gwen/shared';
import { sessionRole, fetchAllInvoicesForAnalytics, type LedgerInvoice } from '../api.js';
import {
  availableFinancialYears,
  buildAnalyticsModel,
  defaultFinancialYear,
  fySelectLabel,
  invoicesForFy,
  type CountPoint,
  type DocumentTypeRow,
  type SpendPoint,
  type VendorRow,
} from '../utils/analytics_model.js';

const { Text, Title } = Typography;

function BarChart({
  points,
  valueLabel,
}: {
  points: SpendPoint[];
  valueLabel: (amount: number) => string;
}) {
  const max = Math.max(...points.map((p) => p.amount), 1);
  if (points.length === 0 || points.every((p) => p.amount === 0)) {
    return <Text type="secondary">No approved spend in this breakdown yet.</Text>;
  }
  return (
    <div role="img" aria-label="Bar chart">
      {points.map((point) => {
        const pct = Math.round((point.amount / max) * 100);
        return (
          <div key={point.key} style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <Text ellipsis style={{ maxWidth: '60%' }} title={point.label}>
                {point.label}
              </Text>
              <Text>{valueLabel(point.amount)}</Text>
            </div>
            <div
              style={{
                height: 10,
                background: 'var(--ant-color-fill-secondary, #f5f5f5)',
                borderRadius: 4,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  background: point.key === 'UNKNOWN' ? '#fa8c16' : '#1677ff',
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CountBars({ points, total }: { points: CountPoint[]; total: number }) {
  const denom = total || 1;
  return (
    <Row gutter={[16, 16]}>
      {points.map((lane) => (
        <Col xs={24} md={12} key={lane.key}>
          <Space>
            <Tag
              color={
                lane.key === 'VISION' || lane.key === 'PDF_SCAN'
                  ? 'purple'
                  : lane.key === 'PDF_TEXT' || lane.key === 'XLSX' || lane.key === 'CSV'
                    ? 'cyan'
                    : 'default'
              }
            >
              {lane.label}
            </Tag>
            <Text>
              {lane.count} / {total}
            </Text>
          </Space>
          <Progress
            percent={Math.round((lane.count / denom) * 100)}
            showInfo={false}
            strokeColor={lane.key === 'VISION' || lane.key === 'PDF_SCAN' ? '#722ed1' : '#1677ff'}
          />
        </Col>
      ))}
    </Row>
  );
}

export function AnalyticsPage() {
  const role = sessionRole();
  const [invoices, setInvoices] = useState<LedgerInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fy, setFy] = useState<string>('all');
  const fyTouched = useRef(false);

  const load = () => {
    setLoading(true);
    void fetchAllInvoicesForAnalytics()
      .then((rows) => {
        setInvoices(rows);
        setError(null);
        setFy((current) => {
          if (!fyTouched.current) return defaultFinancialYear(rows);
          const years = availableFinancialYears(rows);
          if (current === 'all' || years.includes(current)) return current;
          return defaultFinancialYear(rows);
        });
      })
      .catch((err: unknown) => {
        setInvoices(null);
        setError(err instanceof Error ? err.message : 'Could not load invoices');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const scoped = useMemo(() => (invoices ? invoicesForFy(invoices, fy) : []), [invoices, fy]);
  const model = useMemo(() => buildAnalyticsModel(scoped), [scoped]);
  const fyOptions = useMemo(() => {
    const years = invoices ? availableFinancialYears(invoices) : [];
    return [
      { value: 'all', label: fySelectLabel('all') },
      ...years.map((year) => ({ value: year, label: fySelectLabel(year) })),
    ];
  }, [invoices]);

  if (error) {
    return <Alert type="error" showIcon message={error} />;
  }
  if (!invoices) {
    return <Card loading={loading} />;
  }

  const confTotal = model.invoiceCount || 1;

  return (
    <Space direction="vertical" size="large" style={{ width: '100%', maxWidth: 1100, margin: '0 auto' }}>
      <div>
        <Title level={4} style={{ marginBottom: 4 }}>
          <FundOutlined /> Analytics
        </Title>
        <Text type="secondary">
          Spend uses Ben&apos;s stored total_amount on approved and exported_to_tally rows. GST slabs
          are printed line rates, not a browser recompute. Financial year is
          resolveFinancialYear(invoice date), never today. UNKNOWN tax stays HITL. Approve never
          posts to Tally.
        </Text>
      </div>

      {role === 'clerk' ? (
        <Alert
          type="info"
          showIcon
          message="Clerk scope"
          description="These figures are the invoices Fastify returns for this session. Menu hiding is not authorization."
        />
      ) : null}

      <Space wrap>
        <Select
          aria-label="Financial year"
          value={fy}
          onChange={(value) => {
            fyTouched.current = true;
            setFy(value);
          }}
          options={fyOptions}
          style={{ minWidth: 260 }}
        />
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
          Refresh
        </Button>
      </Space>

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Approved + exported spend" value={formatInr(model.spendTotal)} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Document volume" value={model.invoiceCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Spend invoices" value={model.spendInvoiceCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Pending (HITL)" value={model.pendingCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Approved (not yet Tally)" value={model.approvedCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Exported to Tally (W2)" value={model.exportedCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Rejected" value={model.rejectedCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="Expired" value={model.expiredCount} />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic
              title="Approval rate"
              value={Math.round(model.approvalRate * 1000) / 10}
              suffix="%"
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic
              title="Avg extraction confidence"
              value={model.avgConfidence === null ? '—' : model.avgConfidence.toFixed(2)}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Statistic title="UNKNOWN tax spend (HITL)" value={formatInr(model.unknownTaxSpend)} />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="Spend by Indian financial year">
            <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
              1 April – 31 March from the invoice date. An invoice dated 31 March is the prior FY.
            </Text>
            <BarChart points={model.fiscalYears} valueLabel={formatInr} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="Monthly spend (invoice date)">
            <BarChart points={model.monthly} valueLabel={formatInr} />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card title="Spend by printed GST slab">
            <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
              Line totals grouped by the slab Stark/CPU read (0 / 5 / 12 / 18 / 28). A missing rate
              is unread (HITL), not 18% and not 0%.
            </Text>
            <BarChart points={model.gstSlabs} valueLabel={formatInr} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="CGST+SGST vs IGST">
            <BarChart points={model.taxSplit} valueLabel={formatInr} />
            <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
              Split is the stored taxType from GSTIN state codes. This page never calls
              determineTaxType().
            </Text>
          </Card>
        </Col>
      </Row>

      <Card title="Document type (read off the page)">
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          BILL_OF_SUPPLY is not inferred from a ₹0.50 pass. RECEIPT and OTHER have no automatic tax
          treatment.
        </Text>
        <Table<DocumentTypeRow>
          size="small"
          rowKey="key"
          pagination={false}
          dataSource={model.documentTypes}
          columns={[
            {
              title: 'Type',
              dataIndex: 'label',
              key: 'type',
              render: (label: string, row: DocumentTypeRow) => (
                <Tag
                  color={
                    row.key === 'BILL_OF_SUPPLY'
                      ? 'purple'
                      : row.key === 'RECEIPT' || row.key === 'OTHER'
                        ? 'gold'
                        : row.key === 'UNKNOWN'
                          ? 'orange'
                          : 'default'
                  }
                >
                  {label}
                </Tag>
              ),
            },
            { title: 'Volume', dataIndex: 'count', key: 'count', align: 'right' },
            {
              title: 'Spend',
              dataIndex: 'spend',
              key: 'spend',
              align: 'right',
              render: (amount: number) => formatInr(amount),
            },
          ]}
        />
      </Card>

      <Card title="Extraction confidence (stored overall_confidence)">
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          Display only. These bands do not skip HITL or replace Ben&apos;s recompute.
        </Text>
        <Row gutter={[16, 16]}>
          <Col xs={24} md={8}>
            <Tag color="green">≥ 85%</Tag>
            <Progress
              percent={Math.round((model.confidenceBands.high / confTotal) * 100)}
              format={() => String(model.confidenceBands.high)}
            />
          </Col>
          <Col xs={24} md={8}>
            <Tag color="cyan">75–84%</Tag>
            <Progress
              percent={Math.round((model.confidenceBands.mid / confTotal) * 100)}
              format={() => String(model.confidenceBands.mid)}
            />
          </Col>
          <Col xs={24} md={8}>
            <Tag color="orange">&lt; 75%</Tag>
            <Progress
              percent={Math.round((model.confidenceBands.low / confTotal) * 100)}
              format={() => String(model.confidenceBands.low)}
              strokeColor="#fa8c16"
            />
          </Col>
        </Row>
      </Card>

      <Card title="Ingestion lanes">
        <CountBars points={model.lanes} total={model.invoiceCount} />
      </Card>

      {model.pendingByLane.length > 0 ? (
        <Card title="Pending HITL by lane">
          <CountBars points={model.pendingByLane} total={model.pendingCount} />
        </Card>
      ) : null}

      <Card title="Vendor spend (Ben totals)">
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          GSTIN column is a format check of the stored value, not a tax-type decision and not
          authorisation to disclose a ledger.
        </Text>
        <Table<VendorRow>
          size="small"
          rowKey="key"
          pagination={{ pageSize: 10, showSizeChanger: false }}
          scroll={{ x: 640 }}
          dataSource={model.vendors}
          locale={{ emptyText: 'No approved vendor spend yet.' }}
          columns={[
            { title: 'Vendor', dataIndex: 'label', key: 'label', ellipsis: true },
            {
              title: 'Spend',
              dataIndex: 'amount',
              key: 'amount',
              align: 'right',
              render: (amount: number) => formatInr(amount),
            },
            { title: 'Invoices', dataIndex: 'invoiceCount', key: 'invoiceCount', align: 'right' },
            {
              title: 'GSTIN',
              key: 'gstin',
              render: (_: unknown, row: VendorRow) => (
                <Space size={4} wrap>
                  {row.gstinValid ? <Tag color="green">{row.gstinValid} valid</Tag> : null}
                  {row.gstinMissing ? <Tag>{row.gstinMissing} missing</Tag> : null}
                  {row.gstinInvalid ? <Tag color="orange">{row.gstinInvalid} invalid</Tag> : null}
                </Space>
              ),
            },
            {
              title: 'Avg confidence',
              dataIndex: 'avgConfidence',
              key: 'avgConfidence',
              align: 'right',
              render: (value: number | null) => (value === null ? '—' : value.toFixed(2)),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
