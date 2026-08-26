import { Alert, Card, Form, Input, Select, Typography } from 'antd';
import { formatInr } from '@gwen/shared';
import type { LedgerInvoice } from '../components/RecordTable.js';

const { Paragraph, Text } = Typography;

interface CompositionPageProps {
  invoices: LedgerInvoice[];
}

export function CompositionPage({ invoices }: CompositionPageProps) {
  const [form] = Form.useForm<{ invoiceId?: string; brief: string }>();
  const selectedId = Form.useWatch('invoiceId', form);
  const selected = invoices.find((row) => row.id === selectedId);
  const groundedAmount = selected ? Number(selected.totalAmount || 0) : null;

  return (
    <Card title="Composition (Phin / Ferb)">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="Numbers come from Ben (the ledger), never from the writer."
        description="Pick an invoice so the rupee amount is supplied. Phin must not invent a total."
      />
      <Form form={form} layout="vertical">
        <Form.Item label="Grounded invoice" name="invoiceId" rules={[{ required: true }]}>
          <Select
            placeholder="Select a ledger row"
            options={invoices.map((row) => ({
              value: row.id,
              label: `${row.extractedData?.vendorName?.value ?? row.vendorName ?? 'Vendor'} — ${formatInr(Number(row.totalAmount || 0))}`,
            }))}
          />
        </Form.Item>
        {groundedAmount !== null ? (
          <Paragraph>
            Amount from vault: <Text strong>{formatInr(groundedAmount)}</Text>
          </Paragraph>
        ) : null}
        <Form.Item label="Brief" name="brief">
          <Input.TextArea rows={4} placeholder="What should Phin write? Do not type a new total." />
        </Form.Item>
      </Form>
    </Card>
  );
}
