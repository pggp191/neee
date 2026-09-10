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
import { Alert, Button, ConfigProvider, Form, Input, Layout, Menu, Modal, Space, Typography, App as AntdApp, theme } from 'antd';
import {
  AuditOutlined,
  BarChartOutlined,
  BulbOutlined,
  CameraOutlined,
  CheckCircleOutlined,
  CommentOutlined,
  ContactsOutlined,
  DatabaseOutlined,
  EditOutlined,
  LogoutOutlined,
  MoreOutlined,
  SafetyCertificateOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { AdminGate } from './components/AdminGate.js';
import { LoginCard } from './components/LoginCard.js';
import { RecordTable, type LedgerInvoice } from './components/RecordTable.js';
import { AnalyticsPage } from './pages/AnalyticsPage.js';
import { CompositionPage } from './pages/CompositionPage.js';
import { ChatPage } from './pages/ChatPage.js';
import { GatedAnalysisPage } from './pages/GatedAnalysisPage.js';
import { GroundingPage } from './pages/GroundingPage.js';
import { IngestPage } from './pages/IngestPage.js';
import { PoliciesPage } from './pages/PoliciesPage.js';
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
import { PWA_PATHS, PWA_ROUTES, getRouteTitle, selectedMenuKey, stripSearchParam } from './pwa_routes.js';
import type { SessionMe } from '@gwen/shared';

const { Header, Content } = Layout;
const { Title } = Typography;

const THEME_STORAGE_KEY = 'gwen.pwa.theme';
type ThemeMode = 'light' | 'dark';

function readStoredTheme(): ThemeMode {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export type ShellContext = {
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

function AuthShell({
  themeMode,
  onToggleTheme,
}: {
  themeMode: ThemeMode;
  onToggleTheme: () => void;
}) {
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
    if (fromUrl) {
      setSessionToken(fromUrl);
      stripSearchParam('token');
    }
    return Boolean(getSessionToken());
  });
  const { message } = AntdApp.useApp();
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkForm] = Form.useForm<{ telegramUserId: string }>();
  const [me, setMe] = useState<SessionMe | null>(null);
  const [telegramDispatchReady, setTelegramDispatchReady] = useState<boolean | null>(null);
  const [telegramDispatchBlocker, setTelegramDispatchBlocker] = useState<string | null>(null);
  const [hideTelegramWarn, setHideTelegramWarn] = useState(
    () => sessionStorage.getItem('gwen.dismissTelegramTokenWarn') === '1',
  );
  const role = sessionRole();
  const { token } = theme.useToken();
  const isDark = themeMode === 'dark';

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
    document.title = hasSession ? getRouteTitle(location.pathname) : 'Sign in — Gwen ERP';
  }, [hasSession, location.pathname]);

  useEffect(() => {
    const raw = searchParams.get('token');
    if (raw) {
      setSessionToken(raw);
      setHasSession(true);
      stripSearchParam('token');
      const next = new URLSearchParams(searchParams);
      next.delete('token');
      const search = next.toString();
      navigate(
        {
          pathname: location.pathname,
          search: search ? `?${search}` : '',
          hash: location.hash,
        },
        { replace: true },
      );
      return;
    }
    void fetchInvoices();
  }, [searchParams, location.pathname, location.search, location.hash, navigate]);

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
    () =>
      PWA_ROUTES.filter((row) => row.inMenu && (!row.adminOnly || role === 'admin')).map((row) => ({
        key: row.path,
        icon:
          row.path === '/' ? (
            <TableOutlined />
          ) : row.path === '/scan' ? (
            <CameraOutlined />
          ) : row.path === '/analytics' ? (
            <BarChartOutlined />
          ) : row.path === '/compose' ? (
            <EditOutlined />
          ) : row.path === '/chat' ? (
            <CommentOutlined />
          ) : row.path === '/grounding' ? (
            <DatabaseOutlined />
          ) : row.path === '/policies' ? (
            <ContactsOutlined />
          ) : row.path === '/training-review' ? (
            <AuditOutlined />
          ) : (
            <SafetyCertificateOutlined />
          ),
        label: row.label,
      })),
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
    <Layout style={{ minHeight: '100vh', background: token.colorBgLayout }}>
      <Header
        style={{
          height: 'auto',
          lineHeight: 'normal',
          padding: '8px 16px 0',
          background: isDark ? '#001529' : token.colorBgContainer,
          borderBottom: isDark ? undefined : `1px solid ${token.colorBorderSecondary}`,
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
          <Title level={4} style={{ color: isDark ? '#fff' : token.colorText, margin: 0, whiteSpace: 'nowrap' }}>
            Gwen Control
          </Title>
          <Space wrap>
            <Button icon={<BulbOutlined />} onClick={onToggleTheme}>
              {isDark ? 'Light' : 'Dark'}
            </Button>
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
          theme={isDark ? 'dark' : 'light'}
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
      <Content id="gwen-main" role="main" style={{ padding: 16 }}>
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
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);
  const toggleTheme = () => {
    setThemeMode((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        /* private mode */
      }
      return next;
    });
  };

  return (
    <ConfigProvider
      theme={{
        algorithm: themeMode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: { colorPrimary: '#1677ff' },
      }}
    >
      <AntdApp>
        <BrowserRouter>
          <Routes>
            <Route element={<AuthShell themeMode={themeMode} onToggleTheme={toggleTheme} />}>
              <Route path={PWA_PATHS.ledger} element={<LedgerPage />} />
              <Route path={PWA_PATHS.scan} element={<IngestPage />} />
              <Route path={PWA_PATHS.analytics} element={<AnalyticsPage />} />
              <Route path={PWA_PATHS.compose} element={<ComposePage />} />
              <Route path={PWA_PATHS.chat} element={<ChatPage />} />
              <Route path={PWA_PATHS.grounding} element={<GroundingRoute />} />
              <Route path={PWA_PATHS.policies} element={<AdminGate><PoliciesPage /></AdminGate>} />
              <Route path={PWA_PATHS.trainingReview} element={<AdminGate><TrainingReviewPage /></AdminGate>} />
              <Route path={PWA_PATHS.gates} element={<AdminGate><GatedAnalysisPage /></AdminGate>} />
              <Route path={PWA_PATHS.invoice} element={<RecordEditPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AntdApp>
    </ConfigProvider>
  );
}
