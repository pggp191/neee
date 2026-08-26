import { Card, Descriptions, Progress, Tag } from 'antd';
import { formatInr, type ApprovalStatus, type ExtractedInvoice } from '@gwen/shared';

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
  const percent = overallConfidence <= 1 ? Math.round(overallConfidence * 100) : Math.round(overallConfidence);
  return (
    <Card size="small" title="Review summary">
      <Descriptions column={1} size="small">
        <Descriptions.Item label="Vendor">{vendorName}</Descriptions.Item>
        <Descriptions.Item label="Total">{formatInr(totalAmount)}</Descriptions.Item>
        <Descriptions.Item label="Tax type">
          <Tag>{taxType}</Tag>
        </Descriptions.Item>
        <Descriptions.Item label="Document type">
          {extracted.documentType?.value ?? 'UNKNOWN'}
        </Descriptions.Item>
        <Descriptions.Item label="Status">
          <Tag color={STATUS_COLOR[status] || 'default'}>{status.toUpperCase().replace(/_/g, ' ')}</Tag>
        </Descriptions.Item>
        <Descriptions.Item label="Confidence">
          <Progress percent={percent} size="small" />
        </Descriptions.Item>
      </Descriptions>
    </Card>
  );
}
