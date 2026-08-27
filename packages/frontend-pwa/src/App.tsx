import { useEffect, useMemo, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useOutletContext,
  useSearchParams,
} from 'react-router-dom';
import { Alert, Button, ConfigProvider, Form, Input, Layout, Menu, Modal, Space, Typography, message, theme } from 'antd';
import {
  AuditOutlined,
  CameraOutlined,
  CheckCircleOutlined,
  DatabaseOutlined,
  EditOutlined,
  LogoutOutlined,
  MoreOutlined,
  SafetyCertificateOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { LoginCard } from './components/LoginCard.js';
import { RecordTable, type LedgerInvoice } from './components/RecordTable.js';
import { CompositionPage } from './pages/CompositionPage.js';
import { GatedAnalysisPage } from './pages/GatedAnalysisPage.js';
import { GroundingPage } from './pages/GroundingPage.js';
import { IngestPage } from './pages/IngestPage.js';
import { RecordEditPage } from './pages/RecordEditPage.js';
import { TrainingReviewPage } from './pages/TrainingReviewPage.js';
import {
  API_BASE,
  authHeaders,
  clearSessionToken,
  DEFAULT_LEDGER_PAGE_SIZE,
  fetchInvoiceList,
  fetchSessionMe,
  getSessionToken,
  sessionRole,
  setSessionToken,
} from './api.js';
import type { SessionMe } from '@gwen/shared';

const { Header, Content } = Layout;
const { Title } = Typography;

type ShellContext = {
  invoices: LedgerInvoice[];
  invoiceTotal: number;
  page: number;
  pageSize: number;
  pagedByServer: boolean;
  hasMore: boolean;
  loading: boolean;
  listError: string | null;
  refresh: () => Promise<void>;
  onLedgerPageChange: (nextPage: number, nextSize: number) => void;
};

function selectedMenuKey(pathname: string): string {
  if (pathname.startsWith('/scan')) return '/scan';
  if (pathname.startsWith('/compose')) return '/compose';
  if (pathname.startsWith('/grounding')) return '/grounding';
  if (pathname.startsWith('/training-review')) return '/training-review';
  if (pathname.startsWith('/gates')) return '/gates';
  return '/';
}

function AuthShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [invoices, setInvoices] = useState<LedgerInvoice[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_LEDGER_PAGE_SIZE);
  const [pagedByServer, setPagedByServer] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [hasSession, setHasSession] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('token');
    if (fromUrl) setSessionToken(fromUrl);
    return Boolean(getSessionToken());
  });
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkForm] = Form.useForm<{ telegramUserId: string }>();
  const [me, setMe] = useState<SessionMe | null>(null);
  const [telegramDispatchReady, setTelegramDispatchReady] = useState<boolean | null>(null);
  const [telegramDispatchBlocker, setTelegramDispatchBlocker] = useState<string | null>(null);
  const [hideTelegramWarn, setHideTelegramWarn] = useState(
    () => sessionStorage.getItem('gwen.dismissTelegramTokenWarn') === '1',
  );
  const role = sessionRole();

  const fetchInvoices = async (
    nextPage = page,
    nextSize = pageSize,
  ) => {
    if (!getSessionToken()) {
      setHasSession(false);
      setInvoices([]);
      setInvoiceTotal(0);
      return;
    }
    setLoading(true);
    setListError(null);
    try {
      const list = await fetchInvoiceList(nextPage, nextSize);
      setPagedByServer(list.pagedByServer);
      setHasMore(list.hasMore);
      setInvoices(list.items);
      setInvoiceTotal(list.total);
      if (!list.pagedByServer) {
        setPage(nextPage);
        setPageSize(nextSize);
      } else {
        setPage(list.page);
        setPageSize(list.pageSize);
      }
    } catch (err) {
      if (!getSessionToken()) {
        setHasSession(false);
        setInvoices([]);
        setInvoiceTotal(0);
        setListError(null);
        return;
      }
      setListError(err instanceof Error ? err.message : 'Could not load invoices');
    } finally {
      setLoading(false);
    }
  };

  const onLedgerPageChange = (nextPage: number, nextSize: number) => {
    setPage(nextPage);
    setPageSize(nextSize);
    void fetchInvoices(nextPage, nextSize);
  };

  useEffect(() => {
    const token = searchParams.get('token');
    if (token) {
      setSessionToken(token);
      setHasSession(true);
    }
    void fetchInvoices();
  }, [searchParams]);

  useEffect(() => {
    if (!hasSession) {
      setMe(null);
      return;
    }
    void fetchSessionMe()
      .then(setMe)
      .catch(() => setMe(null));
    void fetch(`${API_BASE}/health`)
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as {
          telegramDispatchReady?: boolean;
          telegramDispatchBlocker?: string | null;
        };
        setTelegramDispatchReady(data.telegramDispatchReady ?? null);
        setTelegramDispatchBlocker(data.telegramDispatchBlocker ?? null);
      })
      .catch(() => {
        setTelegramDispatchReady(null);
        setTelegramDispatchBlocker(null);
      });
  }, [hasSession]);

  const handleLinkTelegram = async (values: { telegramUserId: string }) => {
    const res = await fetch(`${API_BASE}/api/auth/link-telegram`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ telegramUserId: values.telegramUserId.trim() }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) throw new Error(data.error || 'Could not link Telegram');
    message.success('Telegram from.id linked. Approve callbacks will match this account.');
    setMe(await fetchSessionMe());
    setLinkOpen(false);
  };

  const menuItems = useMemo(
    () => [
      { key: '/', icon: <TableOutlined />, label: 'Ledger Records' },
      { key: '/scan', icon: <CameraOutlined />, label: 'Ingest & Trace' },
      { key: '/compose', icon: <EditOutlined />, label: 'Compose' },
      { key: '/grounding', icon: <DatabaseOutlined />, label: 'Grounding' },
      ...(role === 'admin'
        ? [
            { key: '/training-review', icon: <AuditOutlined />, label: 'Training (W15)' },
            { key: '/gates', icon: <SafetyCertificateOutlined />, label: 'Gates' },
          ]
        : []),
    ],
    [role],
  );

  if (!hasSession) {
    return (
      <LoginCard
        onLoggedIn={() => {
          setHasSession(true);
          void fetchInvoices();
        }}
      />
    );
  }

  const outlet: ShellContext = {
    invoices,
    invoiceTotal,
    page,
    pageSize,
    pagedByServer,
    hasMore,
    loading,
    listError,
    refresh: () => fetchInvoices(page, pageSize),
    onLedgerPageChange,
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header
        style={{
          height: 'auto',
          lineHeight: 'normal',
          padding: '8px 16px 0',
          background: '#001529',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <Title level={4} style={{ color: '#fff', margin: 0, whiteSpace: 'nowrap' }}>
            Gwen Control
          </Title>
          <Space wrap>
            <Button
              icon={me?.telegramUserId ? <CheckCircleOutlined /> : undefined}
              onClick={() => {
                linkForm.setFieldsValue({ telegramUserId: me?.telegramUserId ?? '' });
                setLinkOpen(true);
              }}
            >
              {me?.telegramUserId ? `Telegram ${me.telegramUserId}` : 'Link Telegram'}
            </Button>
            <Button
              icon={<LogoutOutlined />}
              onClick={() => {
                clearSessionToken();
                setHasSession(false);
                setMe(null);
                setInvoices([]);
                setInvoiceTotal(0);
                navigate('/');
              }}
            >
              Sign out
            </Button>
          </Space>
        </div>
        <Menu
          theme="dark"
          mode="horizontal"
          selectedKeys={[selectedMenuKey(location.pathname)]}
          onClick={(e) => navigate(e.key)}
          overflowedIndicator={
            <span>
              <MoreOutlined /> More
            </span>
          }
          style={{ minWidth: 0, marginTop: 4, background: 'transparent', lineHeight: '40px' }}
          items={menuItems}
        />
      </Header>
      <Content style={{ padding: 16 }}>
        {telegramDispatchReady === false && !hideTelegramWarn ? (
          <Alert
            type="warning"
            showIcon
            closable
            style={{ marginBottom: 16 }}
            message="Telegram cards cannot send until TELEGRAM_BOT_TOKEN is a real BotFather token."
            description={telegramDispatchBlocker ?? undefined}
            onClose={() => {
              sessionStorage.setItem('gwen.dismissTelegramTokenWarn', '1');
              setHideTelegramWarn(true);
            }}
          />
        ) : null}
        <Outlet context={outlet} />
      </Content>
      <Modal
        title={me?.telegramUserId ? 'Replace Telegram from.id' : 'Link Telegram from.id'}
        open={linkOpen}
        onCancel={() => setLinkOpen(false)}
        footer={null}
      >
        <Form
          form={linkForm}
          layout="vertical"
          onFinish={(values) => void handleLinkTelegram(values).catch((err: Error) => message.error(err.message))}
        >
          <Form.Item
            extra="Digits from @userinfobot Id / callback from.id. A 10-digit mobile number will 403 on Approve."
            label="Numeric Telegram user id (from.id)"
            name="telegramUserId"
            rules={[
              { required: true, message: 'User id is required' },
              { pattern: /^\d+$/, message: 'Digits only' },
            ]}
          >
            <Input inputMode="numeric" autoComplete="off" placeholder="e.g. 8844300287" />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            Save
          </Button>
        </Form>
      </Modal>
    </Layout>
  );
}

function LedgerPage() {
  const navigate = useNavigate();
  const { invoices, invoiceTotal, page, pageSize, pagedByServer, hasMore, loading, listError, refresh, onLedgerPageChange } =
    useOutletContext<ShellContext>();
  return (
    <>
      {listError ? <Alert type="warning" showIcon message={listError} style={{ marginBottom: 16 }} /> : null}
      <RecordTable
        invoices={invoices}
        total={invoiceTotal}
        page={page}
        pageSize={pageSize}
        pagedByServer={pagedByServer}
        hasMore={hasMore}
        loading={loading}
        onSelectInvoice={(id) => navigate(`/invoices/${id}`)}
        onRefresh={() => void refresh()}
        onPageChange={onLedgerPageChange}
      />
    </>
  );
}

function ComposePage() {
  const { invoices, loading, listError } = useOutletContext<ShellContext>();
  return <CompositionPage invoices={invoices} loading={loading} listError={listError} />;
}

function GroundingRoute() {
  const { invoices, listError } = useOutletContext<ShellContext>();
  return <GroundingPage invoices={invoices} listError={listError} />;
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
          <Route element={<AuthShell />}>
            <Route path="/" element={<LedgerPage />} />
            <Route path="/scan" element={<IngestPage />} />
            <Route path="/compose" element={<ComposePage />} />
            <Route path="/grounding" element={<GroundingRoute />} />
            <Route path="/training-review" element={<TrainingReviewPage />} />
            <Route path="/gates" element={<GatedAnalysisPage />} />
            <Route path="/invoices/:id" element={<RecordEditPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ConfigProvider>
  );
}
