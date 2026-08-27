import { Card, Descriptions, Progress, Table, Tag, Typography } from 'antd';
import { formatInr, type ApprovalStatus, type ExtractedInvoice } from '@gwen/shared';
import { TaxBreakdownBadge } from './TaxBreakdownBadge.js';

const STATUS_COLOR: Record<string, string> = {
  pending: 'gold',
  approved: 'green',
  rejected: 'red',
  exported_to_tally: 'blue',
  expired: 'default',
};

interface ApprovalCardProps {
  vendorName: string;
  totalAmount: number;
  status: ApprovalStatus;
  overallConfidence: number;
  taxType: string;
  extracted: ExtractedInvoice;
}

export function ApprovalCard({
  vendorName,
  totalAmount,
  status,
  overallConfidence,
  taxType,
  extracted,
}: ApprovalCardProps) {
  const percent =
    overallConfidence <= 1 ? Math.round(overallConfidence * 100) : Math.round(overallConfidence);
  const documentType = extracted.documentType?.value ?? 'UNKNOWN';
  return (
    <Card size="small" title="Review summary">
      <Descriptions column={1} size="small">
        <Descriptions.Item label="Vendor">{vendorName}</Descriptions.Item>
        <Descriptions.Item label="Total">{formatInr(totalAmount)}</Descriptions.Item>
        <Descriptions.Item label="Tax breakdown">
          <TaxBreakdownBadge taxType={taxType} documentType={documentType} />
        </Descriptions.Item>
        <Descriptions.Item label="Document type">
          {documentType.replace(/_/g, ' ')}
        </Descriptions.Item>
        {extracted.cgstAmount || extracted.sgstAmount || extracted.igstAmount ? (
          <Descriptions.Item label="Observed tax (page, not Ben)">
            {extracted.cgstAmount ? `CGST ${formatInr(extracted.cgstAmount.value)} ` : null}
            {extracted.sgstAmount ? `SGST ${formatInr(extracted.sgstAmount.value)} ` : null}
            {extracted.igstAmount ? `IGST ${formatInr(extracted.igstAmount.value)}` : null}
          </Descriptions.Item>
        ) : null}
        <Descriptions.Item label="Status">
          <Tag color={STATUS_COLOR[status] || 'default'}>
            {status.toUpperCase().replace(/_/g, ' ')}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="Confidence">
          <Progress percent={percent} size="small" />
        </Descriptions.Item>
      </Descriptions>
      {extracted.lineItems.length ? (
        <>
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
            Line amounts are what was read off the page. The total above is Ben's stored figure.
          </Typography.Text>
          <Table
            size="small"
            pagination={false}
            rowKey={(_, index) => String(index)}
            style={{ marginTop: 8 }}
            dataSource={extracted.lineItems}
            columns={[
              {
                title: 'Line',
                render: (_, line) => line.description.value,
              },
              {
                title: 'Qty',
                render: (_, line) => line.quantity.value,
              },
              {
                title: 'Rate',
                render: (_, line) => formatInr(line.unitPrice.value),
              },
              {
                title: 'GST %',
                render: (_, line) =>
                  line.taxRate.value === null ? 'not found' : String(line.taxRate.value),
              },
              {
                title: 'Line total (extracted)',
                render: (_, line) => formatInr(line.totalAmount.value),
              },
            ]}
          />
        </>
      ) : null}
    </Card>
  );
}
