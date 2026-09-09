import { Button, Empty, Pagination, Progress, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { formatInr, type ApprovalStatus } from '@gwen/shared';
import { DEFAULT_LEDGER_PAGE_SIZE, type LedgerInvoice } from '../api.js';
import { TaxBreakdownBadge } from './TaxBreakdownBadge.js';

export type { LedgerInvoice };

interface LedgerTableProps {
  invoices: LedgerInvoice[];
  total: number;
  page: number;
  pageSize: number;
  pagedByServer: boolean;
  hasMore: boolean;
  loading: boolean;
  onSelectInvoice: (id: string) => void;
  onPageChange: (page: number, pageSize: number) => void;
}

const STATUS_COLOR: Record<string, string> = {
  pending: 'gold',
  approved: 'green',
  rejected: 'red',
  exported_to_tally: 'blue',
  expired: 'default',
};

function confidencePercent(value: string | number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n <= 1 ? Math.round(n * 100) : Math.round(n);
}

export function LedgerTable({
  invoices,
  total,
  page,
  pageSize,
  pagedByServer,
  hasMore,
  loading,
  onSelectInvoice,
  onPageChange,
}: LedgerTableProps) {
  const pageSlice = pagedByServer
    ? invoices
    : invoices.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);
  const listTotal = pagedByServer ? total : invoices.length;

  const columns: ColumnsType<LedgerInvoice> = [
    {
      title: 'Vendor',
      key: 'vendor',
      render: (_, record) => (
        <strong>{record.extractedData?.vendorName?.value || record.vendorName || '—'}</strong>
      ),
    },
    {
      title: 'Date',
      key: 'date',
      render: (_, record) => record.extractedData?.invoiceDate?.value ?? '—',
    },
    {
      title: 'Total Amount',
      key: 'amount',
      render: (_, record) => formatInr(Number(record.totalAmount || 0)),
    },
    {
      title: 'Confidence',
      dataIndex: 'overallConfidence',
      key: 'confidence',
      render: (conf: string | number) => {
        const percent = confidencePercent(conf);
        const status = percent >= 85 ? 'success' : percent >= 70 ? 'normal' : 'exception';
        return <Progress percent={percent} size="small" status={status} style={{ width: 100 }} />;
      },
    },
    {
      title: 'Lane',
      key: 'lane',
      render: (_, record) => {
        const lane = record.extractedData?.ingestLane;
        return lane ? <Tag>{lane.replace('_', ' ')}</Tag> : <Tag>—</Tag>;
      },
    },
    {
      title: 'Tax',
      key: 'taxType',
      render: (_, record) => (
        <TaxBreakdownBadge
          taxType={record.taxType}
          documentType={record.extractedData?.documentType?.value ?? record.documentType}
        />
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (status: ApprovalStatus) => (
        <Tag color={STATUS_COLOR[status] || 'default'}>
          {status.toUpperCase().replace(/_/g, ' ')}
        </Tag>
      ),
    },
    {
      title: 'Action',
      key: 'action',
      render: (_, record) => (
        <Button type="link" onClick={() => onSelectInvoice(record.id)}>
          Inspect / Edit
        </Button>
      ),
    },
  ];

  return (
    <div>
      <Table
        columns={columns}
        dataSource={pageSlice}
        rowKey="id"
        loading={loading}
        pagination={false}
        scroll={{ x: true }}
        locale={{
          emptyText: (
            <Empty description="No staged invoices yet. Open Ingest & Trace to upload a photo, PDF, xlsx, or csv." />
          ),
        }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
        <Pagination
          current={page}
          pageSize={pageSize}
          total={listTotal}
          showSizeChanger
          pageSizeOptions={['8', '16', '32', '50']}
          showTotal={(count, range) =>
            hasMore || pagedByServer
              ? `${range[0]}–${range[1]}${hasMore ? ' (more available)' : ` of ${count}`}`
              : `${range[0]}–${range[1]} of ${count} invoices`
          }
          defaultPageSize={DEFAULT_LEDGER_PAGE_SIZE}
          onChange={(nextPage, nextSize) => onPageChange(nextPage, nextSize)}
          disabled={loading}
        />
      </div>
    </div>
  );
}
