import { useMemo, useState } from 'react';
import { Button, Space, Table, Tag, Progress, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { formatInr, type ApprovalStatus, type ExtractedInvoice } from '@gwen/shared';
import { API_BASE, authHeaders, sessionRole } from '../api.js';

export type LedgerInvoice = {
  id: string;
  imagePath: string;
  vendorName: string | null;
  totalAmount: string | number | null;
  overallConfidence: string | number;
  extractedData: ExtractedInvoice;
  status: ApprovalStatus;
  taxType: string;
  updatedAt: string;
};

interface RecordTableProps {
  invoices: LedgerInvoice[];
  onSelectInvoice: (id: string) => void;
  onRefresh: () => void;
  loading: boolean;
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

export function RecordTable({ invoices, onSelectInvoice, onRefresh, loading }: RecordTableProps) {
  const [syncing, setSyncing] = useState(false);
  const isAdmin = sessionRole() === 'admin';

  const approved = useMemo(
    () => invoices.filter((row) => row.status === 'approved'),
    [invoices],
  );
  const approvedCount = approved.length;
  const approvedTotal = approved.reduce((sum, row) => sum + Number(row.totalAmount || 0), 0);

  const handleExport = async (mode: 'direct' | 'download') => {
    setSyncing(true);
    try {
      const res = await fetch(`${API_BASE}/api/invoices/export-tally`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mode, targetFormat: 'TALLY_XML' }),
      });
      const data = (await res.json()) as {
        status?: string;
        count?: number;
        message?: string;
        error?: unknown;
        partitions?: Array<{ financialYear: string; payload?: string }>;
      };
      if (res.status === 403) {
        message.error('Export is admin-only.');
        return;
      }
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Export failed');
      }
      if (data.status === 'synced_online') {
        message.success(`Synced ${data.count ?? 0} vouchers to Tally.`);
        onRefresh();
        return;
      }
      if (data.partitions?.length) {
        for (const part of data.partitions) {
          if (!part.payload) continue;
          const blob = new Blob([part.payload], { type: 'text/xml' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `tally_batch_${part.financialYear}_${Date.now()}.xml`;
          a.click();
          URL.revokeObjectURL(url);
        }
        const years = data.partitions.map((part) => part.financialYear).join(' and ');
        message.info(
          data.partitions.length > 1
            ? `Downloaded ${data.partitions.length} files, one per financial year (${years}). Import each into its own Tally company/year.`
            : `Downloaded XML for FY ${years}. Approve never posts to Tally — this button does.`,
        );
        return;
      }
      message.info(data.message || 'No approved invoices to export.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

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
      {isAdmin ? (
        <div
          style={{
            marginBottom: 16,
            padding: 12,
            background: '#f0f5ff',
            borderRadius: 8,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <strong>{approvedCount} invoices approved</strong>
            {' | '}
            Total: {formatInr(approvedTotal)}
          </div>
          <Space>
            <Button
              type="primary"
              onClick={() => void handleExport('direct')}
              disabled={approvedCount === 0}
              loading={syncing}
            >
              Sync Batch to Tally
            </Button>
            <Button
              onClick={() => void handleExport('download')}
              disabled={approvedCount === 0}
              loading={syncing}
            >
              Download XML
            </Button>
          </Space>
        </div>
      ) : null}

      <Table
        columns={columns}
        dataSource={invoices}
        rowKey="id"
        loading={loading}
        pagination={{ pageSize: 8 }}
        scroll={{ x: true }}
      />
    </div>
  );
}
