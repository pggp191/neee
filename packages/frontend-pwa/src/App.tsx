import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, ConfigProvider, Layout, Menu, Typography, theme } from 'antd';
import { CameraOutlined, EditOutlined, TableOutlined } from '@ant-design/icons';
import { CameraScanner } from './components/CameraScanner.js';
import { RecordTable, type LedgerInvoice } from './components/RecordTable.js';
import { CompositionPage } from './pages/CompositionPage.js';
import { RecordEditPage } from './pages/RecordEditPage.js';
import { API_BASE, authHeaders, getSessionToken, setSessionToken } from './api.js';

const { Header, Content } = Layout;
const { Title } = Typography;

function Dashboard() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState('ledger');
  const [invoices, setInvoices] = useState<LedgerInvoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const fetchInvoices = async () => {
    setLoading(true);
    setListError(null);
    try {
      const res = await fetch(`${API_BASE}/api/invoices`, { headers: authHeaders() });
      if (res.status === 401) {
        setListError('Open a Telegram Edit-in-PWA link to attach a session JWT, then reload the ledger.');
        setInvoices([]);
        return;
      }
      if (!res.ok) throw new Error('Could not load invoices');
      setInvoices((await res.json()) as LedgerInvoice[]);
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Could not load invoices');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const token = searchParams.get('token');
    if (token) setSessionToken(token);
    void fetchInvoices();
  }, [searchParams]);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{ display: 'flex', alignItems: 'center', background: '#001529', padding: '0 16px' }}>
        <Title level={4} style={{ color: '#fff', margin: 0, whiteSpace: 'nowrap' }}>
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
            { key: 'compose', icon: <EditOutlined />, label: 'Compose' },
          ]}
        />
      </Header>
      <Content style={{ padding: 16 }}>
        {listError && activeTab === 'ledger' ? (
          <Alert type="warning" showIcon message={listError} style={{ marginBottom: 16 }} />
        ) : null}
        {activeTab === 'scan' ? (
          <CameraScanner
            onUploadSuccess={() => {
              setActiveTab('ledger');
              void fetchInvoices();
            }}
          />
        ) : activeTab === 'compose' ? (
          <CompositionPage invoices={invoices} />
        ) : (
          <RecordTable
            invoices={invoices}
            loading={loading}
            onSelectInvoice={(id) => {
              const token = getSessionToken();
              navigate(token ? `/invoices/${id}?token=${encodeURIComponent(token)}` : `/invoices/${id}`);
            }}
            onRefresh={() => void fetchInvoices()}
          />
        )}
      </Content>
    </Layout>
  );
}

export default function App() {
  return (
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: { colorPrimary: '#1677ff' },
      }}
    >
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/invoices/:id" element={<RecordEditPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ConfigProvider>
  );
}
