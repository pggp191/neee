import { useEffect, useState } from 'react';
import { Alert, App as AntdApp, Button, Card, Form, Input, Radio, Select, Space, Typography, Empty } from 'antd';
import { formatInr, type CompositionResult, type LanguageMode } from '@gwen/shared';
import type { LedgerInvoice } from '../components/RecordTable.js';
import { API_BASE, authHeaders, fetchInvoiceList } from '../api.js';

const { Paragraph, Text } = Typography;

interface CompositionPageProps {
  invoices: LedgerInvoice[];
  loading: boolean;
  listError: string | null;
}

export function CompositionPage({ invoices, loading, listError }: CompositionPageProps) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<{ invoiceId?: string; brief: string; locale: LanguageMode }>();
  const selectedId = Form.useWatch('invoiceId', form);
  const [catalog, setCatalog] = useState<LedgerInvoice[]>(invoices);
  const [catalogLoading, setCatalogLoading] = useState(loading);
  const [catalogError, setCatalogError] = useState(listError);
  const selected = catalog.find((row) => row.id === selectedId);
  const groundedAmount = selected ? Number(selected.totalAmount || 0) : null;
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<CompositionResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    void fetchInvoiceList(1, 100)
      .then((list) => {
        if (cancelled) return;
        setCatalog(list.items);
        setCatalogError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setCatalogError(err instanceof Error ? err.message : 'Could not load invoices');
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleFinish = async (values: { invoiceId: string; brief: string; locale: LanguageMode }) => {
    setSubmitting(true);
    setResult(null);
    try {
      const res = await fetch(`${API_BASE}/api/compose`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(values),
      });
      const data = (await res.json()) as CompositionResult & { error?: string };
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Composition failed');
      }
      setResult(data);
      message.success('Draft ready. Amounts came from the ledger; this was not sent on WhatsApp.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Composition failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title="Composition (Phin / Ferb)">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="Numbers come from Ben (the ledger), never from the writer."
        description="Pick an invoice so the rupee amount is supplied. Generate runs Phin then Ferb. The draft is not a WhatsApp send."
      />
      {catalogError ? <Alert type="warning" showIcon style={{ marginBottom: 16 }} message={catalogError} /> : null}
      {catalog.length === 0 && !catalogLoading ? (
        <Empty description="No ledger rows yet. Ingest a document first, then come back to compose." />
      ) : null}

      <Form
        form={form}
        layout="vertical"
        initialValues={{ locale: 'english_standard' }}
        onFinish={(values) => {
          if (!values.invoiceId) return;
          void handleFinish({
            invoiceId: values.invoiceId,
            brief: values.brief,
            locale: values.locale,
          });
        }}
      >
        <Form.Item
          extra={catalog.length ? `${catalog.length} ledger rows loaded (max 100). Search by vendor.` : undefined}
          label="Grounded invoice"
          name="invoiceId"
          rules={[{ required: true, message: 'Pick a ledger row' }]}
        >
          <Select
            showSearch
            optionFilterProp="label"
            loading={catalogLoading}
            placeholder="Select a ledger row"
            notFoundContent={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No ledger rows yet" />}
            options={catalog.map((row) => ({
              value: row.id,
              label: `${row.extractedData?.vendorName?.value ?? row.vendorName ?? 'Vendor'} — ${formatInr(Number(row.totalAmount || 0))}`,
            }))}
          />
        </Form.Item>
        {groundedAmount !== null ? (
          <Paragraph>
            Amount from vault: <Text strong>{formatInr(groundedAmount)}</Text>
            {selected?.taxType ? (
              <>
                {' '}
                · tax type <Text code>{selected.taxType}</Text>
              </>
            ) : null}
          </Paragraph>
        ) : null}
        <Form.Item label="Locale" name="locale" rules={[{ required: true }]}>
          <Radio.Group>
            <Radio.Button value="english_standard">English</Radio.Button>
            <Radio.Button value="hinglish_conversational">Hinglish</Radio.Button>
            <Radio.Button value="hindi_formal">Hindi</Radio.Button>
          </Radio.Group>
        </Form.Item>
        <Form.Item
          label="Brief"
          name="brief"
          rules={[{ required: true, message: 'Tell Phin what to write' }]}
        >
          <Input.TextArea rows={4} placeholder="What should Phin write? Do not type a new total." />
        </Form.Item>
        <Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting} disabled={!selectedId}>
            Generate draft
          </Button>
        </Form.Item>
      </Form>

      {result ? (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="success"
            showIcon
            message={`Grounded ${result.groundedAmountInr} for ${result.vendorName}.`}
            description="Copy the text below. Sending it on WhatsApp still requires W3 policy + HITL."
          />
          <Card size="small" title="Phin draft">
            <Paragraph>{result.phinDraft}</Paragraph>
          </Card>
          <Card size="small" title="Ferb output">
            <Paragraph copyable>{result.output}</Paragraph>
          </Card>
        </Space>
      ) : null}
    </Card>
  );
}
