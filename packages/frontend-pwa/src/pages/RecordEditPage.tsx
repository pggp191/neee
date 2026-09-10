import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Space,
  Tag,
  Typography,
} from 'antd';
import { CheckOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import { ApprovalCard } from '../components/ApprovalCard.js';
import { BoundingBoxOverlay } from '../components/BoundingBoxOverlay.js';
import { TaxBreakdownBadge } from '../components/TaxBreakdownBadge.js';
import {
  API_BASE,
  authHeaders,
  fetchInvoice,
  fetchLedgerSuggestions,
  isoTimestamp,
  mediaUrl,
  sessionRole,
  setSessionToken,
  type LedgerInvoice,
} from '../api.js';
import { stripSearchParam } from '../pwa_routes.js';
import { parseStarkOverlayBoxes, type OverlayBox, type OverlayField } from '../utils/ocr_boxes.js';

const { Text } = Typography;

function lowConfidence(score: number | undefined): boolean {
  return typeof score === 'number' && score < 0.8;
}

function enrichOverlayBoxes(
  boxes: OverlayBox[],
  extracted: LedgerInvoice['extractedData'],
): OverlayBox[] {
  if (!extracted) return boxes;
  return boxes.map((box) => {
    const field = extracted[box.field];
    return {
      ...box,
      value: box.value ?? (field?.value != null ? String(field.value) : undefined),
      confidence: box.confidence ?? field?.confidence,
    };
  });
}

function fieldWrap(active: boolean): CSSProperties | undefined {
  if (!active) return undefined;
  return { outline: '2px solid #1677ff', outlineOffset: 2, borderRadius: 6 };
}

function applyInvoiceToForm(
  form: { setFieldsValue: (values: Record<string, unknown>) => void },
  data: LedgerInvoice,
): void {
  const extracted = data.extractedData;
  form.setFieldsValue({
    vendorName: extracted?.vendorName.value ?? data.vendorName ?? '',
    invoiceNumber: extracted?.invoiceNumber?.value,
    totalAmount: Number(data.totalAmount ?? extracted?.totalAmount.value ?? 0),
    invoiceDate: extracted?.invoiceDate.value ?? '',
    vendorGstin: extracted?.vendorGstin?.value ?? data.vendorGstin ?? '',
    buyerGstin: extracted?.buyerGstin?.value ?? data.buyerGstin ?? '',
  });
}

export function RecordEditPage() {
  const { message } = AntdApp.useApp();
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const tokenFromUrl = searchParams.get('token');

  const [invoice, setInvoice] = useState<LedgerInvoice | null>(null);
  const [ledgerSuggestions, setLedgerSuggestions] = useState<
    Awaited<ReturnType<typeof fetchLedgerSuggestions>>
  >([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [form] = Form.useForm();
  const [activeField, setActiveField] = useState<OverlayField | null>(null);

  const focusField = (field: OverlayField) => {
    setActiveField(field);
    form.scrollToField(field);
    window.setTimeout(() => {
      document.getElementById(`gwen-field-${field}`)?.focus();
    }, 50);
  };

  useEffect(() => {
    if (tokenFromUrl) {
      setSessionToken(tokenFromUrl);
      stripSearchParam('token');
    }
  }, [tokenFromUrl]);

  const loadInvoice = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [data, suggestions] = await Promise.all([
        fetchInvoice(id),
        fetchLedgerSuggestions(id),
      ]);
      setInvoice(data);
      setLedgerSuggestions(suggestions);
      applyInvoiceToForm(form, data);
    } catch (err) {
      setInvoice(null);
      setLedgerSuggestions([]);
      setLoadError(err instanceof Error ? err.message : 'Load failed');
      message.error(err instanceof Error ? err.message : 'Load failed');
    } finally {
      setLoading(false);
    }
  }, [id, form]);

  useEffect(() => {
    void loadInvoice();
  }, [id, tokenFromUrl, loadInvoice]);

  const handleSaveAndApprove = async (values: {
    vendorName: string;
    invoiceNumber?: string;
    totalAmount: number;
    invoiceDate: string;
    vendorGstin?: string;
    buyerGstin?: string;
  }) => {
    if (!invoice || !id) return;
    const expectedUpdatedAt = isoTimestamp(invoice.updatedAt);
    if (!expectedUpdatedAt) {
      message.error('Missing updated_at on this row. Reload before approving.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/invoices/${id}/approve`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          ...values,
          expectedUpdatedAt,
        }),
      });
      if (res.status === 409) {
        setConflict(true);
        message.error(
          'This invoice changed or expired while you were editing. Your form was kept — review the fields and retry.',
        );
        try {
          const fresh = await fetchInvoice(id);
          setInvoice(fresh);
        } catch {
          /* keep typed form values even if reload fails */
        }
        return;
      }
      if (res.status === 403) {
        throw new Error('Only an admin can approve. Corrections still need a Telegram Approve tap.');
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        const detail = typeof body.error === 'string' ? body.error : 'Failed to approve invoice';
        throw new Error(detail);
      }
      setConflict(false);
      message.success('Invoice stored as approved. Sync to Tally from the Ledger when ready.');
      navigate('/');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleReject = async () => {
    if (!invoice || !id) return;
    const expectedUpdatedAt = isoTimestamp(invoice.updatedAt);
    if (!expectedUpdatedAt) {
      message.error('Missing updated_at on this row. Reload before rejecting.');
      return;
    }
    setRejecting(true);
    try {
      const res = await fetch(`${API_BASE}/api/invoices/${id}/reject`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expectedUpdatedAt }),
      });
      if (res.status === 409) {
        setConflict(true);
        message.error(
          'This invoice changed or expired while you were editing. Your form was kept — review the fields and retry.',
        );
        try {
          const fresh = await fetchInvoice(id);
          setInvoice(fresh);
        } catch {
          /* keep typed form values even if reload fails */
        }
        return;
      }
      if (res.status === 403) {
        throw new Error('Only an admin can reject. Clerks review here; an admin taps Reject on Telegram or this page.');
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        const detail = typeof body.error === 'string' ? body.error : 'Failed to reject invoice';
        throw new Error(detail);
      }
      setConflict(false);
      message.success('Invoice rejected. Nothing was posted to Tally.');
      navigate('/');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Reject failed');
    } finally {
      setRejecting(false);
    }
  };

  if (loading) return <Card loading />;
  if (!invoice) {
    return (
      <Alert
        type="error"
        showIcon
        message={loadError ?? 'Invoice not found or the magic link expired.'}
        description="Ask Telegram to send a fresh Edit in PWA link. A spoken or WhatsApp 'approve' is never an approval."
      />
    );
  }

  const extracted = invoice.extractedData;
  const canApprove = sessionRole() === 'admin' && invoice.status === 'pending';
  const rasterPreview = /\.(jpe?g|png|webp|gif)$/i.test(invoice.imagePath);
  const overlayBoxes = rasterPreview
    ? enrichOverlayBoxes(parseStarkOverlayBoxes(invoice.rawExtracted), extracted)
    : [];
  const documentType = extracted?.documentType?.value ?? invoice.documentType ?? 'UNKNOWN';

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto' }}>
      <Row gutter={[24, 24]}>
        <Col xs={24} md={12}>
          <Card title="Original document">
            {rasterPreview ? (
              <BoundingBoxOverlay
                src={mediaUrl(invoice.imagePath)}
                alt="Original upload"
                boxes={overlayBoxes}
                activeField={activeField}
                onSelectField={focusField}
              />
            ) : (
              <Alert
                type="info"
                showIcon
                message="This intake is a PDF or spreadsheet. The original file is stored; there is no raster preview."
                description={invoice.imagePath.split(/[\\/]/).pop()}
              />
            )}
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {conflict ? (
              <Alert
                type="error"
                showIcon
                message="Optimistic concurrency: this row moved under you"
                description="Save sends the loaded updated_at. A 24-hour expiry sweep or another editor wins. Your typed values were kept — review them and save again."
              />
            ) : null}
            {extracted ? (
              <ApprovalCard
                vendorName={extracted.vendorName.value}
                totalAmount={Number(invoice.totalAmount || 0)}
                status={invoice.status}
                overallConfidence={Number(invoice.overallConfidence)}
                taxType={invoice.taxType}
                extracted={extracted}
              />
            ) : (
              <Alert
                type="warning"
                showIcon
                message="extracted_data could not be parsed. Totals on this page still come from the invoice row Ben stored."
              />
            )}
            {ledgerSuggestions.length > 0 ? (
              <Alert
                type="info"
                showIcon
                message={`Suggested: ${ledgerSuggestions[0].ledgerName} (not applied)`}
                description={
                  ledgerSuggestions
                    .map(
                      (row) =>
                        `${row.ledgerName} — used on a prior ${row.vendorName} invoice (score ${row.score.toFixed(2)})`,
                    )
                    .join(' · ') +
                  '. Review in HITL. This does not skip approval, raise confidence, or change Ben totals.'
                }
              />
            ) : null}
            {invoice.taxType === 'UNKNOWN' && documentType !== 'BILL_OF_SUPPLY' ? (
              <Alert
                type="warning"
                showIcon
                message="Tax type is UNKNOWN. Missing or malformed GSTIN never defaults to intra-state. HITL must pick the treatment."
              />
            ) : null}
            <Card
              title={
                <Space wrap>
                  <span>Edit and verify fields</span>
                  <Tag color={invoice.status === 'approved' ? 'green' : 'gold'}>
                    {invoice.status.toUpperCase().replace(/_/g, ' ')}
                  </Tag>
                  {extracted?.ingestLane ? <Tag>{extracted.ingestLane.replace('_', ' ')}</Tag> : null}
                  <TaxBreakdownBadge taxType={invoice.taxType} documentType={documentType} />
                </Space>
              }
              extra={
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => {
                    setConflict(false);
                    void loadInvoice();
                  }}
                >
                  Reload
                </Button>
              }
            >
              <Form form={form} layout="vertical" onFinish={(values) => void handleSaveAndApprove(values)}>
                <div style={fieldWrap(activeField === 'vendorName')}>
                <Form.Item
                  label={
                    <Space>
                      Vendor / party name
                      {lowConfidence(extracted?.vendorName.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="vendorName"
                  rules={[{ required: true, message: 'Vendor is required' }]}
                >
                  <Input id="gwen-field-vendorName" onFocus={() => setActiveField('vendorName')} />
                </Form.Item>
                </div>

                <div style={fieldWrap(activeField === 'invoiceNumber')}>
                <Form.Item
                  label={
                    <Space>
                      Invoice number
                      {lowConfidence(extracted?.invoiceNumber?.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="invoiceNumber"
                >
                  <Input id="gwen-field-invoiceNumber" onFocus={() => setActiveField('invoiceNumber')} />
                </Form.Item>
                </div>

                <div style={fieldWrap(activeField === 'invoiceDate')}>
                <Form.Item
                  label={
                    <Space>
                      Date (YYYY-MM-DD)
                      {lowConfidence(extracted?.invoiceDate.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="invoiceDate"
                  rules={[
                    { required: true, message: 'Date is required' },
                    { pattern: /^\d{4}-\d{2}-\d{2}$/, message: 'Use YYYY-MM-DD' },
                  ]}
                >
                  <Input id="gwen-field-invoiceDate" onFocus={() => setActiveField('invoiceDate')} />
                </Form.Item>
                </div>

                <div style={fieldWrap(activeField === 'totalAmount')}>
                <Form.Item
                  label={
                    <Space>
                      Total amount (Ben stored)
                      {lowConfidence(extracted?.totalAmount.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="totalAmount"
                  rules={[{ required: true, message: 'Amount is required' }]}
                >
                  <InputNumber
                    id="gwen-field-totalAmount"
                    style={{ width: '100%' }}
                    precision={2}
                    addonBefore="₹"
                    onFocus={() => setActiveField('totalAmount')}
                  />
                </Form.Item>
                </div>

                <Form.Item
                  extra="15-character GSTIN. First two digits are the state code Ben uses for CGST+SGST vs IGST."
                  label="Vendor GSTIN"
                  name="vendorGstin"
                  rules={[
                    {
                      pattern: /^$|^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
                      message: '15-character GSTIN required',
                    },
                  ]}
                  normalize={(value: string | undefined) => value?.trim().toUpperCase() ?? ''}
                >
                  <Input placeholder="Not extracted" disabled={!canApprove} />
                </Form.Item>
                <Form.Item
                  extra="Missing either GSTIN keeps tax type UNKNOWN and stays HITL."
                  label="Buyer GSTIN"
                  name="buyerGstin"
                  rules={[
                    {
                      pattern: /^$|^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
                      message: '15-character GSTIN required',
                    },
                  ]}
                  normalize={(value: string | undefined) => value?.trim().toUpperCase() ?? ''}
                >
                  <Input placeholder="Not extracted" disabled={!canApprove} />
                </Form.Item>
                <Form.Item label="Tax breakdown (server determineTaxType, not a model)">
                  <TaxBreakdownBadge taxType={invoice.taxType} documentType={documentType} />
                </Form.Item>
                <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
                  Save sends expectedUpdatedAt={invoice.updatedAt || 'missing'} so a mid-edit
                  expiry cannot overwrite this row.
                </Text>

                <Space style={{ width: '100%', justifyContent: 'flex-end', marginTop: 16 }} wrap>
                  <Popconfirm
                    title="Reject this invoice?"
                    description="Status becomes rejected. This does not post to Tally."
                    okText="Reject"
                    okButtonProps={{ danger: true }}
                    cancelText="Keep pending"
                    onConfirm={() => void handleReject()}
                  >
                    <Button danger disabled={!canApprove} loading={rejecting}>
                      Reject
                    </Button>
                  </Popconfirm>
                  <Button icon={<CloseOutlined />} onClick={() => navigate('/')}>
                    Cancel
                  </Button>
                  <Button
                    type="primary"
                    htmlType="submit"
                    icon={<CheckOutlined />}
                    disabled={!canApprove}
                    loading={saving}
                  >
                    Save &amp; Approve
                  </Button>
                </Space>
                {!canApprove ? (
                  <Text type="secondary">
                    Approve and Reject are admin-only and do not export to Tally. Clerks review here;
                    an admin taps Approve or Reject on Telegram or this page.
                  </Text>
                ) : null}
              </Form>
            </Card>
          </Space>
        </Col>
      </Row>
    </div>
  );
}
