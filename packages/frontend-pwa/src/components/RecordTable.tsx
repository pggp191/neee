import { useMemo, useState } from 'react';
import { Button, Space, Tag, App as AntdApp } from 'antd';
import { formatInr } from '@gwen/shared';
import { API_BASE, authHeaders, sessionRole, type LedgerInvoice } from '../api.js';
import { LedgerTable } from './LedgerTable.js';

export type { LedgerInvoice };

interface RecordTableProps {
  invoices: LedgerInvoice[];
  total: number;
  page: number;
  pageSize: number;
  pagedByServer: boolean;
  hasMore: boolean;
  onSelectInvoice: (id: string) => void;
  onRefresh: () => void;
  onPageChange: (page: number, pageSize: number) => void;
  loading: boolean;
}

export function RecordTable({
  invoices,
  total,
  page,
  pageSize,
  pagedByServer,
  hasMore,
  onSelectInvoice,
  onRefresh,
  onPageChange,
  loading,
}: RecordTableProps) {
  const [syncing, setSyncing] = useState(false);
  const isAdmin = sessionRole() === 'admin';
  const { message } = AntdApp.useApp();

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
            <strong>
              {approvedCount} invoice{approvedCount === 1 ? '' : 's'} approved
              {pagedByServer ? ' in this page' : ''}
            </strong>
            {' | '}
            Total: {formatInr(approvedTotal)}
            {pagedByServer ? (
              <Tag style={{ marginLeft: 8 }}>
                Export still posts every approved row, not only this page
              </Tag>
            ) : null}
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

      <LedgerTable
        invoices={invoices}
        total={total}
        page={page}
        pageSize={pageSize}
        pagedByServer={pagedByServer}
        hasMore={hasMore}
        loading={loading}
        onSelectInvoice={onSelectInvoice}
        onPageChange={onPageChange}
      />
    </div>
  );
}
