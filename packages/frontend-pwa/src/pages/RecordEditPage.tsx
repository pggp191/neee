import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Row,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { ApprovalCard } from '../components/ApprovalCard.js';
import type { LedgerInvoice } from '../components/RecordTable.js';
import { API_BASE, authHeaders, mediaUrl, sessionRole, setSessionToken } from '../api.js';

const { Text } = Typography;

function isoTimestamp(value: string | Date): string {
  return typeof value === 'string' ? value : value.toISOString();
}

function lowConfidence(score: number | undefined): boolean {
  return typeof score === 'number' && score < 0.8;
}

export function RecordEditPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const tokenFromUrl = searchParams.get('token');

  const [invoice, setInvoice] = useState<LedgerInvoice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [form] = Form.useForm();

  useEffect(() => {
    if (tokenFromUrl) setSessionToken(tokenFromUrl);
  }, [tokenFromUrl]);

  useEffect(() => {
    async function fetchInvoice() {
      if (!id) return;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(`${API_BASE}/api/invoices/${id}`, {
          headers: authHeaders(),
        });
        if (res.status === 401) {
          throw new Error('Session expired. Re-issue the Edit in PWA link from Telegram.');
        }
        if (!res.ok) throw new Error('Could not load invoice data');
        const data = (await res.json()) as LedgerInvoice;
        setInvoice(data);
        form.setFieldsValue({
          vendorName: data.extractedData.vendorName.value,
          invoiceNumber: data.extractedData.invoiceNumber?.value,
          totalAmount: Number(data.totalAmount ?? data.extractedData.totalAmount.value),
          invoiceDate: data.extractedData.invoiceDate.value,
        });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Load failed');
        message.error(err instanceof Error ? err.message : 'Load failed');
      } finally {
        setLoading(false);
      }
    }
    void fetchInvoice();
  }, [id, form, tokenFromUrl]);

  const handleSaveAndApprove = async (values: {
    vendorName: string;
    invoiceNumber?: string;
    totalAmount: number;
    invoiceDate: string;
  }) => {
    if (!invoice || !id) return;
    try {
      const res = await fetch(`${API_BASE}/api/invoices/${id}/approve`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          ...values,
          expectedUpdatedAt: isoTimestamp(invoice.updatedAt),
        }),
      });
      if (res.status === 409) throw new Error('This invoice changed or expired. Reload and retry.');
      if (res.status === 403) {
        throw new Error('Only an admin can approve. Corrections still need a Telegram Approve tap.');
      }
      if (!res.ok) throw new Error('Failed to approve invoice');
      message.success('Invoice stored as approved. Sync to Tally from the Ledger when ready.');
      navigate('/');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Save failed');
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

  return (
    <div style={{ padding: 24, maxWidth: 1100, margin: '0 auto' }}>
      <Row gutter={[24, 24]}>
        <Col xs={24} md={12}>
          <Card title="Original scanned document">
            <img
              src={mediaUrl(invoice.imagePath)}
              alt="Original upload"
              style={{ width: '100%', maxHeight: 450, objectFit: 'contain' }}
            />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <ApprovalCard
              vendorName={extracted.vendorName.value}
              totalAmount={Number(invoice.totalAmount || 0)}
              status={invoice.status}
              overallConfidence={Number(invoice.overallConfidence)}
              taxType={invoice.taxType}
              extracted={extracted}
            />
            <Card
              title={
                <Space>
                  <span>Edit and verify fields</span>
                  <Tag color={invoice.status === 'approved' ? 'green' : 'gold'}>
                    {invoice.status.toUpperCase().replace(/_/g, ' ')}
                  </Tag>
                </Space>
              }
            >
              <Form form={form} layout="vertical" onFinish={(values) => void handleSaveAndApprove(values)}>
                <Form.Item
                  label={
                    <Space>
                      Vendor / party name
                      {lowConfidence(extracted.vendorName.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="vendorName"
                  rules={[{ required: true, message: 'Vendor is required' }]}
                >
                  <Input />
                </Form.Item>

                <Form.Item label="Invoice number" name="invoiceNumber">
                  <Input />
                </Form.Item>

                <Form.Item
                  label="Date (YYYY-MM-DD)"
                  name="invoiceDate"
                  rules={[
                    { required: true, message: 'Date is required' },
                    { pattern: /^\d{4}-\d{2}-\d{2}$/, message: 'Use YYYY-MM-DD' },
                  ]}
                >
                  <Input />
                </Form.Item>

                <Form.Item
                  label={
                    <Space>
                      Total amount
                      {lowConfidence(extracted.totalAmount.confidence) ? (
                        <Tag color="orange">low confidence</Tag>
                      ) : null}
                    </Space>
                  }
                  name="totalAmount"
                  rules={[{ required: true, message: 'Amount is required' }]}
                >
                  <InputNumber style={{ width: '100%' }} precision={2} addonBefore="₹" />
                </Form.Item>

                <Form.Item label="Tax type">
                  <Input value={invoice.taxType} disabled />
                </Form.Item>

                <Space style={{ width: '100%', justifyContent: 'flex-end', marginTop: 16 }}>
                  <Button icon={<CloseOutlined />} onClick={() => navigate('/')}>
                    Cancel
                  </Button>
                  <Button type="primary" htmlType="submit" icon={<CheckOutlined />} disabled={!canApprove}>
                    Save &amp; Approve
                  </Button>
                </Space>
                {!canApprove ? (
                  <Text type="secondary">
                    Approve is admin-only and does not export to Tally. Clerks review here; an admin
                    taps Approve on Telegram or this page.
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
