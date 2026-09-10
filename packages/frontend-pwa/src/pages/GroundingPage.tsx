import { useEffect, useState } from 'react';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Form,
  Input,
  Select,
  Space,
  Table,
  Tabs,
  Typography,
  Upload,
} from 'antd';
import {
  formatInr,
  type GeneratedQueryResult,
  type LedgerListItem,
  type LibraryAskResult,
  type LibraryDocument,
  type ReconciliationReport,
  type VaultQueryKind,
  type VaultResult,
  type WebResearchResult,
} from '@gwen/shared';
import { API_BASE, authHeaders, sessionRole, type LedgerInvoice } from '../api.js';
import { LibraryCitations } from '../components/LibraryCitations.js';

const { Paragraph, Text } = Typography;
const { TextArea } = Input;

interface GroundingPageProps {
  invoices: LedgerInvoice[];
  listError: string | null;
}

const VAULT_KINDS: { value: VaultQueryKind; label: string; adminOnly: boolean }[] = [
  { value: 'INVOICE_STATUS', label: 'Invoice status', adminOnly: false },
  { value: 'LEDGER_BALANCE', label: 'Ledger balance', adminOnly: true },
  { value: 'VENDOR_HISTORY', label: 'Vendor history', adminOnly: true },
  { value: 'CONTACT_POLICY', label: 'Contact policy', adminOnly: true },
  { value: 'APPROVED_TOTALS', label: 'Approved totals', adminOnly: true },
];

export function GroundingPage({ invoices, listError }: GroundingPageProps) {
  const { message } = AntdApp.useApp();
  const role = sessionRole();
  const isAdmin = role === 'admin';
  const [vaultForm] = Form.useForm<{
    kind: VaultQueryKind;
    ledgerName?: string;
    invoiceId?: string;
    phoneNumber?: string;
    fromDate?: string;
    toDate?: string;
    companyId?: string;
    stateCode?: string;
  }>();
  const vaultKind = Form.useWatch('kind', vaultForm) ?? 'INVOICE_STATUS';
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultResult, setVaultResult] = useState<VaultResult | null>(null);
  const [researchBusy, setResearchBusy] = useState(false);
  const [research, setResearch] = useState<WebResearchResult | null>(null);
  const [queryBusy, setQueryBusy] = useState(false);
  const [queryResult, setQueryResult] = useState<GeneratedQueryResult | null>(null);
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [ledgersBusy, setLedgersBusy] = useState(false);
  const [ledgers, setLedgers] = useState<LedgerListItem[]>([]);
  const [ledgersHasMore, setLedgersHasMore] = useState(false);
  const [libraryDocs, setLibraryDocs] = useState<LibraryDocument[]>([]);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryAskBusy, setLibraryAskBusy] = useState(false);
  const [libraryAsk, setLibraryAsk] = useState<LibraryAskResult | null>(null);

  const postJson = async (path: string, body: unknown) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
    }
    return data;
  };

  const runVault = async (values: {
    kind: VaultQueryKind;
    ledgerName?: string;
    invoiceId?: string;
    phoneNumber?: string;
    fromDate?: string;
    toDate?: string;
    companyId?: string;
    stateCode?: string;
  }) => {
    setVaultBusy(true);
    setVaultResult(null);
    try {
      const body: Record<string, string> = { kind: values.kind };
      for (const key of [
        'ledgerName',
        'invoiceId',
        'phoneNumber',
        'fromDate',
        'toDate',
        'companyId',
        'stateCode',
      ] as const) {
        const value = values[key]?.trim();
        if (value) body[key] = value;
      }
      const data = (await postJson('/api/vault', body)) as VaultResult;
      setVaultResult(data);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Vault query failed');
    } finally {
      setVaultBusy(false);
    }
  };

  const runResearch = async (values: { query: string }) => {
    setResearchBusy(true);
    setResearch(null);
    try {
      const data = (await postJson('/api/research', values)) as WebResearchResult;
      setResearch(data);
      message.success('Wrapped as untrusted data. Numbers here are not ledger facts.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Research failed');
    } finally {
      setResearchBusy(false);
    }
  };

  const runQuery = async (values: { question: string }) => {
    setQueryBusy(true);
    setQueryResult(null);
    try {
      const data = (await postJson('/api/query', values)) as GeneratedQueryResult;
      setQueryResult(data);
      if (!data.accepted) {
        message.warning(data.rejectionReason ?? 'Grey SQL was rejected');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setQueryBusy(false);
    }
  };

  const loadLedgers = async (values?: { companyId?: string; stateCode?: string }) => {
    setLedgersBusy(true);
    try {
      const params = new URLSearchParams({ limit: '50', offset: '0' });
      const companyId = values?.companyId?.trim();
      const stateCode = values?.stateCode?.trim();
      if (companyId) params.set('companyId', companyId);
      if (stateCode) params.set('stateCode', stateCode);
      const res = await fetch(`${API_BASE}/api/ledgers?${params}`, { headers: authHeaders() });
      const data = (await res.json()) as { items?: LedgerListItem[]; hasMore?: boolean; error?: string };
      if (res.status === 403) throw new Error('Ledgers are admin-only.');
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load ledgers');
      setLedgers(data.items ?? []);
      setLedgersHasMore(Boolean(data.hasMore));
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Could not load ledgers');
    } finally {
      setLedgersBusy(false);
    }
  };

  const runReconcile = async () => {
    setReconcileBusy(true);
    setReport(null);
    try {
      const data = (await postJson('/api/reconcile', {})) as ReconciliationReport;
      setReport(data);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Reconcile failed');
    } finally {
      setReconcileBusy(false);
    }
  };

  const loadLibrary = async () => {
    setLibraryBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/library/documents?limit=50&offset=0`, {
        headers: authHeaders(),
      });
      const data = (await res.json()) as { items?: LibraryDocument[]; error?: string };
      if (res.status === 403) throw new Error('Library is admin-only.');
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load library');
      setLibraryDocs(data.items ?? []);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Could not load library');
    } finally {
      setLibraryBusy(false);
    }
  };

  const runLibraryAsk = async (values: { query: string; documentId?: string }) => {
    setLibraryAskBusy(true);
    setLibraryAsk(null);
    try {
      const body: Record<string, unknown> = { query: values.query };
      if (values.documentId) body.documentId = values.documentId;
      const data = (await postJson('/api/library/ask', body)) as LibraryAskResult;
      setLibraryAsk(data);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Library ask failed');
    } finally {
      setLibraryAskBusy(false);
    }
  };

  useEffect(() => {
    if (isAdmin) void loadLibrary();
  }, [isAdmin]);

  const kindOptions = VAULT_KINDS.filter((item) => isAdmin || !item.adminOnly);

  return (
    <Card title="Grounding (Ben / Tom / Grey / Jarvis / Library)">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="Money and policy come from Postgres. Web text and books are untrusted data."
        description="Vault is Ben (exact ledger name, never fuse.js). Research is Tom (no model). Query is Grey then Ben on the read-only role. Reconcile is TypeScript differences plus Jarvis narrative. Library (Bookworm) stores a PDF copy plus MiniLM chunks; Phin answers as opinion. Nothing here posts to Tally or WhatsApp."
      />
      {listError ? <Alert type="warning" showIcon style={{ marginBottom: 16 }} message={listError} /> : null}
      <Tabs
        items={[
          {
            key: 'vault',
            label: 'Vault (W7)',
            children: (
              <Form
                form={vaultForm}
                layout="vertical"
                initialValues={{ kind: 'INVOICE_STATUS' }}
                onFinish={(values) => void runVault(values)}
              >
                <Form.Item label="Query kind" name="kind" rules={[{ required: true }]}>
                  <Select options={kindOptions.map((item) => ({ value: item.value, label: item.label }))} />
                </Form.Item>
                {vaultKind === 'INVOICE_STATUS' ? (
                  <>
                    <Form.Item
                      extra="Paste a UUID from Ledger Records. The dropdown is only the currently loaded page."
                      label="Invoice id"
                      name="invoiceId"
                      rules={[{ required: true, message: 'Invoice UUID is required' }]}
                    >
                      <Input placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
                    </Form.Item>
                    {invoices.length > 0 ? (
                      <Form.Item label="Loaded page (shortcut)">
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          placeholder="Fill the UUID from this page"
                          onChange={(id: string) => vaultForm.setFieldValue('invoiceId', id)}
                          options={invoices.map((row) => ({
                            value: row.id,
                            label: `${row.extractedData?.vendorName?.value ?? row.vendorName ?? 'Vendor'} — ${row.status}`,
                          }))}
                        />
                      </Form.Item>
                    ) : null}
                  </>
                ) : null}
                {vaultKind === 'LEDGER_BALANCE' || vaultKind === 'VENDOR_HISTORY' ? (
                  <Form.Item
                    extra="Exact ledger / vendor name. Fuzzy match is not authorisation to disclose a balance."
                    label="Ledger or vendor name"
                    name="ledgerName"
                    rules={[{ required: true, message: 'Name is required' }]}
                  >
                    <Input />
                  </Form.Item>
                ) : null}
                {vaultKind === 'LEDGER_BALANCE' ? (
                  <Space>
                    <Form.Item extra="Tally company id, not a Gwen tenant." label="Company (optional)" name="companyId">
                      <Input placeholder="DEFAULT" />
                    </Form.Item>
                    <Form.Item extra="GSTIN state digits. Never a tax treatment." label="State code (optional)" name="stateCode">
                      <Input placeholder="27" maxLength={2} />
                    </Form.Item>
                  </Space>
                ) : null}
                {vaultKind === 'CONTACT_POLICY' ? (
                  <Form.Item
                    extra="Exact E.164 phone from contact_policies. Not a fuzzy ledger lookup."
                    label="Phone"
                    name="phoneNumber"
                    rules={[{ required: true, message: 'Phone is required' }]}
                  >
                    <Input placeholder="+9198…" />
                  </Form.Item>
                ) : null}
                {vaultKind === 'APPROVED_TOTALS' ? (
                  <Space>
                    <Form.Item label="From (YYYY-MM-DD)" name="fromDate">
                      <Input placeholder="optional" />
                    </Form.Item>
                    <Form.Item label="To (YYYY-MM-DD)" name="toDate">
                      <Input placeholder="optional" />
                    </Form.Item>
                  </Space>
                ) : null}
                <Button type="primary" htmlType="submit" loading={vaultBusy}>
                  Run vault query
                </Button>
                {vaultResult ? (
                  <div style={{ marginTop: 16 }}>
                    <Text type="secondary">
                      {vaultResult.rowCount} row(s). Totals, if any, are Ben amounts.
                    </Text>
                    <Table
                      size="small"
                      style={{ marginTop: 8 }}
                      pagination={false}
                      dataSource={vaultResult.rows.map((row, index) => ({ key: String(index), ...row }))}
                      columns={
                        vaultResult.rows[0]
                          ? Object.keys(vaultResult.rows[0]).map((key) => ({
                              key,
                              title: key,
                              dataIndex: key,
                              ellipsis: true,
                              render: (value: unknown) => {
                                const money =
                                  /amount|balance/i.test(key) &&
                                  (typeof value === 'number' ||
                                    (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))));
                                return money ? formatInr(Number(value)) : String(value ?? '');
                              },
                            }))
                          : []
                      }
                    />
                  </div>
                ) : null}
              </Form>
            ),
          },
          {
            key: 'research',
            label: 'Research (W9)',
            children: (
              <Form layout="vertical" onFinish={(values: { query: string }) => void runResearch(values)}>
                <Form.Item
                  extra="A URL is fetched (SSRF-guarded). Other text is a search. Output is wrapped as untrusted data."
                  label="Query or https URL"
                  name="query"
                  rules={[{ required: true, message: 'Query is required' }]}
                >
                  <Input />
                </Form.Item>
                <Button type="primary" htmlType="submit" loading={researchBusy}>
                  Fetch
                </Button>
                {research ? (
                  <Paragraph
                    style={{ marginTop: 16, whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}
                    copyable
                  >
                    {research.wrapped}
                  </Paragraph>
                ) : null}
              </Form>
            ),
          },
          ...(isAdmin
            ? [
                {
                  key: 'library',
                  label: 'Library (Bookworm)',
                  children: (
                    <Space direction="vertical" style={{ width: '100%' }} data-testid="library-tab">
                      <Alert
                        type="warning"
                        showIcon
                        message="Bookworm is a shelf, not a tenth agent."
                        description="Digital PDF only. Original stays under uploads/library. Answers cite pages plus an optional Tom quote. Never Tally, never WhatsApp."
                      />
                      <Upload
                        accept="application/pdf"
                        maxCount={1}
                        showUploadList
                        beforeUpload={async (file) => {
                          const form = new FormData();
                          form.append('file', file);
                          try {
                            const res = await fetch(`${API_BASE}/api/library/documents`, {
                              method: 'POST',
                              headers: authHeaders(),
                              body: form,
                            });
                            const data = (await res.json()) as { error?: string };
                            if (!res.ok) {
                              throw new Error(typeof data.error === 'string' ? data.error : 'Upload failed');
                            }
                            message.success('Queued for text-only ingest');
                            await loadLibrary();
                          } catch (err) {
                            message.error(err instanceof Error ? err.message : 'Upload failed');
                          }
                          return false;
                        }}
                      >
                        <Button>Upload digital PDF</Button>
                      </Upload>
                      <Button onClick={() => void loadLibrary()} loading={libraryBusy}>
                        Refresh list
                      </Button>
                      <Table
                        size="small"
                        pagination={false}
                        loading={libraryBusy}
                        dataSource={libraryDocs}
                        rowKey="id"
                        columns={[
                          { title: 'Title', dataIndex: 'title', ellipsis: true },
                          { title: 'Status', dataIndex: 'status', width: 120 },
                          { title: 'Pages', dataIndex: 'pageCount', width: 80, render: (v: number | null) => v ?? '—' },
                          { title: 'Chunks', dataIndex: 'chunkCount', width: 80 },
                        ]}
                      />
                      <Form layout="vertical" onFinish={(values) => void runLibraryAsk(values)}>
                        <Form.Item label="Book (optional)" name="documentId">
                          <Select
                            allowClear
                            placeholder="All ready books"
                            options={libraryDocs
                              .filter((row) => row.status === 'ready')
                              .map((row) => ({ value: row.id, label: row.title }))}
                          />
                        </Form.Item>
                        <Form.Item
                          extra="Example: according to the book, as the linear curve what should this current stock behave in the future"
                          label="Ask the library"
                          name="query"
                          rules={[{ required: true, message: 'Query is required' }]}
                        >
                          <TextArea rows={3} />
                        </Form.Item>
                        <Button type="primary" htmlType="submit" loading={libraryAskBusy}>
                          Ask
                        </Button>
                      </Form>
                      {libraryAsk ? <LibraryCitations result={libraryAsk} /> : null}
                    </Space>
                  ),
                },
                {
                  key: 'ledgers',
                  label: 'Ledgers',
                  children: (
                    <Space direction="vertical" style={{ width: '100%' }}>
                      <Form
                        layout="inline"
                        onFinish={(values: { companyId?: string; stateCode?: string }) => void loadLedgers(values)}
                      >
                        <Form.Item extra="Tally company key, not a tenant." label="Company" name="companyId">
                          <Input placeholder="DEFAULT" />
                        </Form.Item>
                        <Form.Item label="State code" name="stateCode">
                          <Input placeholder="27" maxLength={2} />
                        </Form.Item>
                        <Form.Item>
                          <Button type="primary" htmlType="submit" loading={ledgersBusy}>
                            Load ledgers
                          </Button>
                        </Form.Item>
                      </Form>
                      {ledgersHasMore ? (
                        <Text type="secondary">More rows exist. Narrow company or state.</Text>
                      ) : null}
                      <Table
                        size="small"
                        pagination={false}
                        dataSource={ledgers}
                        rowKey="id"
                        columns={[
                          { title: 'Name', dataIndex: 'name', ellipsis: true },
                          { title: 'Parent', dataIndex: 'parentGroup', ellipsis: true },
                          { title: 'Company', dataIndex: 'companyId', width: 120 },
                          { title: 'State', dataIndex: 'stateCode', width: 80, render: (value: string | null) => value ?? '—' },
                          {
                            title: 'Side',
                            dataIndex: 'isDebit',
                            width: 72,
                            render: (value: boolean) => (value ? 'Dr' : 'Cr'),
                          },
                          {
                            title: 'Closing',
                            dataIndex: 'closingBalance',
                            render: (value: string) => formatInr(Number(value)),
                          },
                        ]}
                      />
                    </Space>
                  ),
                },
                {
                  key: 'query',
                  label: 'Grey query (W11)',
                  children: (
                    <Form layout="vertical" onFinish={(values: { question: string }) => void runQuery(values)}>
                      <Form.Item
                        extra="Grey drafts one SELECT. sql_guard rejects anything else. Ben runs it on gwen_readonly and always rolls back."
                        label="Analytical question"
                        name="question"
                        rules={[{ required: true, message: 'Question is required' }]}
                      >
                        <TextArea rows={3} />
                      </Form.Item>
                      <Button type="primary" htmlType="submit" loading={queryBusy}>
                        Draft and execute
                      </Button>
                      {queryResult ? (
                        <div style={{ marginTop: 16 }}>
                          <Text type={queryResult.accepted ? 'success' : 'danger'}>
                            {queryResult.accepted
                              ? `Accepted. ${queryResult.rowCount} row(s).`
                              : queryResult.rejectionReason}
                          </Text>
                          <Paragraph style={{ marginTop: 8 }} copyable>
                            {queryResult.sql}
                          </Paragraph>
                          {queryResult.rows.length > 0 ? (
                            <Table
                              size="small"
                              pagination={false}
                              dataSource={queryResult.rows.map((row, index) => ({
                                key: String(index),
                                ...row,
                              }))}
                              columns={Object.keys(queryResult.rows[0] ?? {}).map((key) => ({
                                key,
                                title: key,
                                dataIndex: key,
                                ellipsis: true,
                                render: (value: unknown) => String(value ?? ''),
                              }))}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </Form>
                  ),
                },
                {
                  key: 'reconcile',
                  label: 'Reconcile (Jarvis)',
                  children: (
                    <Space direction="vertical" style={{ width: '100%' }}>
                      <Alert
                        type="warning"
                        showIcon
                        message="Jarvis explains. TypeScript subtracts."
                        description="Runs against approved invoices only. A finding is not a Tally post and not a W1 Pass 2 miss."
                      />
                      <Button type="primary" loading={reconcileBusy} onClick={() => void runReconcile()}>
                        Reconcile approved invoices
                      </Button>
                      {report ? (
                        <Table
                          size="small"
                          pagination={false}
                          dataSource={report.findings.map((finding, index) => ({
                            key: String(index),
                            ...finding,
                          }))}
                          columns={[
                            { title: 'Kind', dataIndex: 'kind', width: 180 },
                            {
                              title: 'Difference',
                              dataIndex: 'statedDifference',
                              render: (value: number | null) =>
                                value === null ? '—' : formatInr(value),
                            },
                            { title: 'Narrative', dataIndex: 'narrative', ellipsis: true },
                          ]}
                        />
                      ) : null}
                    </Space>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Card>
  );
}
