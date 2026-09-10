# Architecture Plan — File 07 of 13: React + Ant Design PWA (Camera Scanner & Ledger Views)

This final file establishes the **React + Ant Design Progressive Web App (PWA)**, featuring the **Mobile Camera Scanner**, **Live Ledger Data Table**, and **Deep-Link Invoice Review Editor**.

  

### 1. PWA Package Configuration

#### `packages/frontend-pwa/package.json`

JSON

```
{
  "name": "@gwen/frontend-pwa",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "@ant-design/icons": "^5.3.6",
    "@gwen/shared": "workspace:*",
    "antd": "^5.16.2",
    "react": "^18.2.0",
    "react-dom": "^18.2.0",
    "react-router-dom": "^6.22.3"
  },
  "devDependencies": {
    "@types/react": "^18.2.79",
    "@types/react-dom": "^18.2.25",
    "@vitejs/plugin-react": "^4.2.1",
    "typescript": "^5.4.5",
    "vite": "^5.2.8",
    "vite-plugin-pwa": "^0.19.8"
  }
}
```

### 2. Vite & PWA Manifest Setup (`packages/frontend-pwa/vite.config.ts`)

Configures service workers, offline capabilities, and Android standalone installation.

  

TypeScript

```
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'apple-touch-icon.png'],
      manifest: {
        name: 'Gwen ERP & Invoice Control',
        short_name: 'Gwen ERP',
        description: 'AI-Powered Ledger, Document Scanner & Human-in-the-Loop Gateway',
        theme_color: '#1677ff',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    host: '0.0.0.0',
  },
});
```

### 3. Mobile Camera Scanner (`packages/frontend-pwa/src/components/CameraScanner.tsx`)

Allows taking a photo of a physical bill or handwritten note directly on Android and uploading it to Stark for immediate extraction.

  

TypeScript

```
import React, { useRef, useState } from 'react';
import { Button, Card, message, Progress, Space, Typography } from 'antd';
import { CameraOutlined, UploadOutlined, CheckCircleOutlined } from '@ant-design/icons';

const { Title, Text } = Typography;

interface CameraScannerProps {
  onUploadSuccess: (invoiceId: string) => void;
}

export const CameraScanner: React.FC<CameraScannerProps> = ({ onUploadSuccess }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const handleFileCapture = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setPreviewUrl(URL.createObjectURL(file));
    setUploading(true);

    const formData = new FormData();
    formData.append('document', file);
    formData.append('source', 'pwa');

    try {
      const response = await fetch('http://localhost:3000/api/invoices/upload', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        throw new Error('Failed to upload document');
      }

      const data = await response.json();
      message.success('Receipt uploaded. Stark OCR extraction in progress...');
      onUploadSuccess(data.invoiceId);
    } catch (err: any) {
      message.error(err.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Card style={{ maxWidth: 500, margin: '0 auto', textAlign: 'center' }}>
      <Title level={4}>Scan Receipt or Bill</Title>
      <Text type="secondary">Capture handwritten receipts or digital invoices for Stark OCR.</Text>

      <div style={{ margin: '24px 0' }}>
        {previewUrl ? (
          <img
            src={previewUrl}
            alt="Preview"
            style={{ width: '100%', maxHeight: 300, objectFit: 'contain', borderRadius: 8 }}
          />
        ) : (
          <div
            style={{
              height: 180,
              background: '#f5f5f5',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 8,
              border: '2px dashed #d9d9d9',
            }}
          >
            <CameraOutlined style={{ fontSize: 48, color: '#bfbfbf' }} />
          </div>
        )}
      </div>

      <input
        type="file"
        accept="image/*"
        capture="environment"
        ref={fileInputRef}
        style={{ display: 'none' }}
        onChange={handleFileCapture}
      />

      <Space orientation="vertical" style={{ width: '100%' }}>
        <Button
          type="primary"
          icon={<CameraOutlined />}
          size="large"
          block
          loading={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? 'Processing Image...' : 'Take Photo with Camera'}
        </Button>
      </Space>
    </Card>
  );
};
```

### 4. Live Ledger Data Table (`packages/frontend-pwa/src/components/RecordTable.tsx`)

Displays all extracted vouchers, current verification status, and confidence scores. The control bar above the table is the **only** Tally export path: push a batch to port 9000, or download XML if Tally is offline.

TypeScript

```
import React, { useState } from 'react';
import { Table, Tag, Progress, Button, Space, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { formatInr, type InvoiceRecord } from '@gwen/shared';

interface RecordTableProps {
  invoices: InvoiceRecord[];
  onSelectInvoice: (id: string) => void;
  onRefresh: () => void;
  loading: boolean;
}

export const RecordTable: React.FC<RecordTableProps> = ({ invoices, onSelectInvoice, onRefresh, loading }) => {
  const [syncing, setSyncing] = useState(false);

  const approvedCount = invoices.filter(i => i.status === 'approved').length;
  const approvedTotal = invoices
    .filter(i => i.status === 'approved')
    .reduce((sum, i) => sum + Number(i.totalAmount || 0), 0);

  const handleSyncTally = async (forceDownload = false) => {
    setSyncing(true);
    try {
      const res = await fetch(`http://localhost:3000/api/invoices/export-tally${forceDownload ? '?format=xml' : ''}`, { method: 'POST' });
      const data = await res.json();
      if (!forceDownload && data.status === 'synced_online') {
        message.success(`Successfully synced ${data.count} vouchers to Tally!`);
        onRefresh();
      } else if (data.partitions?.length) {
        // One file PER FINANCIAL YEAR. The server never merges two years into one
        // envelope, because Tally imports into whichever company/year is active and the
        // minority year would be misfiled silently. In April this legitimately downloads
        // two files, so name each one with its FY rather than a timestamp alone.
        for (const part of data.partitions) {
          const blob = new Blob([part.payload], { type: 'text/xml' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `tally_batch_${part.financialYear}_${Date.now()}.xml`;
          a.click();
          URL.revokeObjectURL(url);
        }
        const years = data.partitions.map((p: { financialYear: string }) => p.financialYear).join(' and ');
        message.info(
          data.partitions.length > 1
            ? `Downloaded ${data.partitions.length} files, one per financial year (${years}). Import each into its own Tally company/year.`
            : `Tally offline. Downloaded XML file with ${data.count} vouchers (FY ${years}).`
        );
      } else {
        message.info(data.message || 'No approved invoices to export.');
      }
    } catch (err: any) {
      message.error(err.message || 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const columns: ColumnsType<InvoiceRecord> = [
    {
      title: 'Vendor',
      dataIndex: ['extractedData', 'vendorName', 'value'],
      key: 'vendor',
      render: (text) => <strong>{text}</strong>,
    },
    {
      title: 'Total (₹)',
      dataIndex: ['extractedData', 'totalAmount', 'value'],
      key: 'amount',
      render: (amount: number) => formatInr(amount),
    },
    {
      title: 'Confidence',
      dataIndex: 'overallConfidence',
      key: 'confidence',
      render: (conf: number) => {
        const percent = Math.round(conf * 100);
        const status = percent >= 85 ? 'success' : percent >= 70 ? 'normal' : 'exception';
        return <Progress percent={percent} size="small" status={status} style={{ width: 100 }} />;
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => {
        const colorMap: Record<string, string> = {
          pending: 'gold',
          approved: 'green',
          rejected: 'red',
          exported_to_tally: 'blue',
          expired: 'default',
        };
        return <Tag color={colorMap[status] || 'default'}>{status.toUpperCase().replace(/_/g, ' ')}</Tag>;
      },
    },
    {
      title: 'Action',
      key: 'action',
      render: (_, record) => (
        <Space size="middle">
          <Button type="link" onClick={() => onSelectInvoice(record.id)}>
            Inspect / Edit
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div style={{ marginBottom: 16, padding: 12, background: '#f0f5ff', borderRadius: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <strong>{approvedCount} Invoices Approved</strong> | Total: {formatInr(approvedTotal)}
        </div>
        <Space>
          <Button type="primary" onClick={() => handleSyncTally(false)} disabled={approvedCount === 0} loading={syncing}>
            🔄 Sync Batch to Tally
          </Button>
          <Button onClick={() => handleSyncTally(true)} disabled={approvedCount === 0} loading={syncing}>
            💾 Download XML
          </Button>
        </Space>
      </div>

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
};
```

### 5. Deep-Link Invoice Edit View (`packages/frontend-pwa/src/pages/RecordEditPage.tsx`)

The landing page when clicking the **"✏️ Edit in PWA"** deep-link button from Telegram.

  

TypeScript

```
import React, { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Card, Form, Input, InputNumber, Button, Row, Col, Typography, message, Tag, Space } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import type { InvoiceRecord } from '@gwen/shared';

const { Title, Text } = Typography;

export const RecordEditPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  const [invoice, setInvoice] = useState<InvoiceRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [form] = Form.useForm();

  useEffect(() => {
    async function fetchInvoice() {
      try {
        const res = await fetch(`http://localhost:3000/api/invoices/${id}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error('Could not load invoice data');
        const data: InvoiceRecord = await res.json();
        setInvoice(data);
        form.setFieldsValue({
          vendorName: data.extractedData.vendorName.value,
          invoiceNumber: data.extractedData.invoiceNumber?.value,
          totalAmount: data.extractedData.totalAmount.value,
          invoiceDate: data.extractedData.invoiceDate.value,
        });
      } catch (err: any) {
        message.error(err.message);
      } finally {
        setLoading(false);
      }
    }
    fetchInvoice();
  }, [id, token, form]);

  const handleSaveAndApprove = async (values: any) => {
    if (!invoice) return;
    try {
      const res = await fetch(`http://localhost:3000/api/invoices/${id}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          ...values,
          expectedUpdatedAt: invoice.updatedAt,
        }),
      });

      if (res.status === 409) throw new Error('This invoice changed or expired. Reload and retry.');
      if (!res.ok) throw new Error('Failed to approve invoice');
      message.success('Invoice corrected and stored in ERP. Sync to Tally from the Ledger when ready.');
    } catch (err: any) {
      message.error(err.message);
    }
  };

  if (loading) return <Card loading={true} />;
  if (!invoice) return <Text>Invoice not found or expired.</Text>;

  return (
    <div style={{ padding: 24, maxWidth: 1000, margin: '0 auto' }}>
      <Row gutter={[24, 24]}>
        {/* Left: Original Photo / Scanned Document */}
        <Col xs={24} md={12}>
          <Card title="Original Scanned Document">
            <img
              src={`http://localhost:3000/media/${invoice.imagePath.split(/[\\/]/).pop()}`}
              alt="Scanned Receipt"
              style={{ width: '100%', maxHeight: 450, objectFit: 'contain' }}
            />
          </Card>
        </Col>

        {/* Right: Editable Form with Confidence Ratings */}
        <Col xs={24} md={12}>
          <Card
            title={
              <Space>
                <span>Edit & Verify Fields</span>
                <Tag color={invoice.status === 'approved' ? 'green' : 'gold'}>
                  {invoice.status.toUpperCase()}
                </Tag>
              </Space>
            }
          >
            <Form form={form} layout="vertical" onFinish={handleSaveAndApprove}>
              <Form.Item label="Vendor / Party Name" name="vendorName" required>
                <Input />
              </Form.Item>

              <Form.Item label="Invoice Number" name="invoiceNumber">
                <Input />
              </Form.Item>

              <Form.Item label="Date (YYYY-MM-DD)" name="invoiceDate" required>
                <Input />
              </Form.Item>

              <Form.Item label="Total Amount (₹)" name="totalAmount" required>
                <InputNumber style={{ width: '100%' }} precision={2} prefix="₹" />
              </Form.Item>

              <Space style={{ width: '100%', justifyContent: 'flex-end', marginTop: 16 }}>
                <Button icon={<CloseOutlined />}>Cancel</Button>
                <Button type="primary" htmlType="submit" icon={<CheckOutlined />}>
                  Save & Approve
                </Button>
              </Space>
            </Form>
          </Card>
        </Col>
      </Row>
    </div>
  );
};
```

### 6. App Root (`packages/frontend-pwa/src/App.tsx`)

Live routes (not this sample): `/` ledger, `/scan` ingest, `/compose` W6, `/chat` W5, `/grounding` W7/W9/W11/Jarvis + admin Ledgers + admin Library (Bookworm W17), `/policies` W3 admin allowlist + Stacy QR, `/training-review` W15, `/gates` counters + pinned models + folder paths (read-only), `/invoices/:id` edit + admin Reject. Reject never posts to Tally. Policies and Chat never send WhatsApp. Gates never writes `.env`. Library is a tab on Grounding, not a tenth PWA path.

TypeScript

```
import React, { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, useNavigate } from 'react-router-dom';
import { Layout, Menu, Typography, ConfigProvider, theme } from 'antd';
import { CameraOutlined, TableOutlined } from '@ant-design/icons';
import { CameraScanner } from './components/CameraScanner';
import { RecordTable } from './components/RecordTable';
import { RecordEditPage } from './pages/RecordEditPage';
import type { InvoiceRecord } from '@gwen/shared';

const { Header, Content } = Layout;
const { Title } = Typography;

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('ledger');
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchInvoices = async () => {
    setLoading(true);
    try {
      const res = await fetch('http://localhost:3000/api/invoices');
      if (res.ok) setInvoices(await res.json());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInvoices();
  }, []);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{ display: 'flex', alignItems: 'center', background: '#001529', padding: '0 16px' }}>
        <Title level={4} style={{ color: '#fff', margin: 0 }}>
          Gwen Control
        </Title>
        <Menu
          theme="dark"
          mode="horizontal"
          selectedKeys={[activeTab]}
          onClick={(e) => setActiveTab(e.key)}
          style={{ flex: 1, minWidth: 0, marginLeft: 24 }}
          items={[
            { key: 'ledger', icon: <TableOutlined />, label: 'Ledger Records' },
            { key: 'scan', icon: <CameraOutlined />, label: 'Scan Document' },
          ]}
        />
      </Header>
      <Content style={{ padding: 16 }}>
        {activeTab === 'scan' ? (
          <CameraScanner onUploadSuccess={() => { setActiveTab('ledger'); fetchInvoices(); }} />
        ) : (
          <RecordTable
            invoices={invoices}
            loading={loading}
            onSelectInvoice={(id) => navigate(`/invoices/${id}`)}
            onRefresh={fetchInvoices}
          />
        )}
      </Content>
    </Layout>
  );
};

export default function App() {
  return (
    <ConfigProvider theme={{ algorithm: theme.defaultAlgorithm }}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/invoices/:id" element={<RecordEditPage />} />
        </Routes>
      </BrowserRouter>
    </ConfigProvider>
  );
}
```

### Architecture Overview Summary

You now have the full set of 7 architecture and code specification files:

  

1. **File 01**: `docker-compose.yml` (Postgres 16, Redis), PM2 Windows configuration, `.env.example`.
    
      
    
2. **File 02**: Monorepo workspace setup & `@gwen/shared` Zod contracts (Invoices, Outbox, Policies, Telegram tokens).
    
      
    
3. **File 03**: Database schema, Drizzle ORM relations, indexes, migrations, and seeds.
    
      
    
4. **File 04**: Fastify server core, Gwen 2-pass router (1-retry policy), and BullMQ outbox worker.
    
      
    
5. **File 06**: Telegram Webhook controller, interactive cards, inline button callbacks, and deep links.
    
      
    
6. **File 05**: Agent subsystems (Stark OCR, Ben ERP/Tally XML, Stacy WhatsApp, Ferb Hindi/Hinglish).
    
      
    
7. **File 07**: React + Ant Design PWA with Camera Scanner, Ledger Table, and Deep-Link Editor.
    
      
    

### Quick Start in Cursor

1. Create the monorepo folder structure.
    
      
    
2. Place the files into `packages/shared`, `packages/backend`, and `packages/frontend-pwa`.
    
      
    
3. Run `pnpm install` in the root.
    
      
    
4. Run `docker compose up -d` to spin up Postgres and Redis.
    
      
    
5. Run `pnpm db:migrate && pnpm db:seed` to prepare the database.
    
      
    
6. Launch dev processes: `pnpm dev:backend`, `pnpm dev:worker`, and `pnpm dev:pwa`.