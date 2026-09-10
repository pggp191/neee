import {
  ExtractedInvoiceSchema,
  GatesDashboardSchema,
  IngestJobStatusSchema,
  SessionMeSchema,
  StacyQrSchema,
  StacyStatusSchema,
  LedgerSuggestionListSchema,
  TrainingUnverifiedListSchema,
  TrainingVerifyResultSchema,
  WorkstationHealthSchema,
  type ApprovalStatus,
  type ExtractedInvoice,
  type GatesDashboard,
  type IngestJobStatus,
  type LedgerSuggestion,
  type SessionMe,
  type StacyQr,
  type StacyStatus,
  type TrainingUnverifiedRow,
  type WorkstationHealth,
} from '@gwen/shared';

/** Empty in Vite so `/api` and `/media` stay same-origin and hit the dev proxy. */
export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

export const DEFAULT_LEDGER_PAGE_SIZE = 8;

export const SESSION_TOKEN_KEY = 'gwen.jwt';

const LEGACY_LOCAL_SESSION_KEYS = [
  SESSION_TOKEN_KEY,
  'jwt',
  'token',
  'gwen.token',
  'gwen.session',
] as const;

function clearLegacyLocalStorageSession(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    for (const key of LEGACY_LOCAL_SESSION_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    /* private mode */
  }
}

export function getSessionToken(): string | null {
  clearLegacyLocalStorageSession();
  if (typeof sessionStorage === 'undefined') return null;
  return sessionStorage.getItem(SESSION_TOKEN_KEY);
}

export function setSessionToken(token: string): void {
  clearLegacyLocalStorageSession();
  sessionStorage.setItem(SESSION_TOKEN_KEY, token);
}

export function clearSessionToken(): void {
  clearLegacyLocalStorageSession();
  sessionStorage.removeItem(SESSION_TOKEN_KEY);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getSessionToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export type SessionRole = 'admin' | 'clerk';

function decodeJwtPayload(token: string): { role?: string; sub?: string } | null {
  const part = token.split('.')[1];
  if (!part) return null;
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=');
  return JSON.parse(atob(padded)) as { role?: string; sub?: string };
}

export function sessionRole(): SessionRole | null {
  const token = getSessionToken();
  if (!token) return null;
  try {
    const payload = decodeJwtPayload(token);
    if (payload?.role === 'admin' || payload?.role === 'clerk') return payload.role;
  } catch {
    return null;
  }
  return null;
}

export function sessionUserId(): string | null {
  const token = getSessionToken();
  if (!token) return null;
  try {
    const sub = decodeJwtPayload(token)?.sub;
    return typeof sub === 'string' && sub.length > 0 ? sub : null;
  } catch {
    return null;
  }
}

export function mediaUrl(imagePath: string): string {
  const name = imagePath.split(/[\\/]/).pop() ?? '';
  return `${API_BASE}/media/${encodeURIComponent(name)}`;
}

export function isoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  return '';
}

export async function fetchSessionMe(): Promise<SessionMe> {
  const res = await fetch(`${API_BASE}/api/auth/me`, { headers: authHeaders() });
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error('Could not load the signed-in account');
  return SessionMeSchema.parse(await res.json());
}

/** Drizzle jsonb can arrive double-encoded as a string. Never default documentType. */
export function parseExtractedData(raw: unknown): ExtractedInvoice | null {
  let value: unknown = raw;
  for (let i = 0; i < 2; i += 1) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
  }
  const parsed = ExtractedInvoiceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type LedgerInvoice = {
  id: string;
  imagePath: string;
  vendorName: string | null;
  vendorGstin: string | null;
  buyerGstin: string | null;
  documentType: string;
  totalAmount: string | number | null;
  overallConfidence: string | number;
  extractedData: ExtractedInvoice | null;
  rawExtracted: unknown;
  status: ApprovalStatus;
  taxType: string;
  updatedAt: string;
  createdAt: string;
};

export type InvoiceListPage = {
  items: LedgerInvoice[];
  total: number;
  page: number;
  pageSize: number;
  pagedByServer: boolean;
  hasMore: boolean;
};

export function coerceLedger(row: unknown): LedgerInvoice {
  const rec = (row ?? {}) as Record<string, unknown>;
  const status = rec.status;
  return {
    id: String(rec.id ?? ''),
    imagePath: String(rec.imagePath ?? rec.image_path ?? ''),
    vendorName: (rec.vendorName ?? rec.vendor_name ?? null) as string | null,
    vendorGstin: (rec.vendorGstin ?? rec.vendor_gstin ?? null) as string | null,
    buyerGstin: (rec.buyerGstin ?? rec.buyer_gstin ?? null) as string | null,
    documentType: String(rec.documentType ?? rec.document_type ?? 'UNKNOWN'),
    totalAmount: (rec.totalAmount ?? rec.total_amount ?? null) as string | number | null,
    overallConfidence: (rec.overallConfidence ?? rec.overall_confidence ?? 0) as string | number,
    extractedData: parseExtractedData(rec.extractedData ?? rec.extracted_data),
    rawExtracted: rec.extractedData ?? rec.extracted_data ?? null,
    status: (
      status === 'pending' ||
      status === 'approved' ||
      status === 'rejected' ||
      status === 'exported_to_tally' ||
      status === 'expired'
        ? status
        : 'pending'
    ) as ApprovalStatus,
    taxType: String(rec.taxType ?? rec.tax_type ?? 'UNKNOWN'),
    updatedAt: isoTimestamp(rec.updatedAt ?? rec.updated_at),
    createdAt: isoTimestamp(rec.createdAt ?? rec.created_at),
  };
}

export function parseInvoiceListPayload(
  body: unknown,
  page: number,
  pageSize: number,
): InvoiceListPage {
  if (Array.isArray(body)) {
    const items = body.map(coerceLedger);
    return {
      items,
      total: items.length,
      page,
      pageSize,
      pagedByServer: false,
      hasMore: false,
    };
  }
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>;
    const rawItems = rec.items ?? rec.data ?? rec.rows;
    if (Array.isArray(rawItems)) {
      const items = rawItems.map(coerceLedger);
      const limit = Number(rec.limit ?? pageSize);
      const pageSizeSafe = Number.isFinite(limit) && limit > 0 ? limit : pageSize;
      const offsetRaw = Number(rec.offset ?? (page - 1) * pageSizeSafe);
      const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
      const hasMore = Boolean(rec.hasMore);
      const total = hasMore ? offset + items.length + 1 : offset + items.length;
      return {
        items,
        total,
        page: Math.floor(offset / pageSizeSafe) + 1,
        pageSize: pageSizeSafe,
        pagedByServer: true,
        hasMore,
      };
    }
  }
  return { items: [], total: 0, page, pageSize, pagedByServer: false, hasMore: false };
}

async function readError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === 'string' ? body.error : fallback;
}

export async function fetchInvoiceList(
  page = 1,
  pageSize = DEFAULT_LEDGER_PAGE_SIZE,
): Promise<InvoiceListPage> {
  const offset = Math.max(0, (page - 1) * pageSize);
  const params = new URLSearchParams({
    limit: String(pageSize),
    offset: String(offset),
  });
  const res = await fetch(`${API_BASE}/api/invoices?${params}`, { headers: authHeaders() });
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error(await readError(res, 'Could not load invoices'));
  return parseInvoiceListPayload(await res.json(), page, pageSize);
}

export async function fetchAllInvoicesForAnalytics(): Promise<LedgerInvoice[]> {
  const pageSize = 100;
  const first = await fetchInvoiceList(1, pageSize);
  if (!first.pagedByServer) return first.items;
  const all = [...first.items];
  let page = 2;
  let hasMore = first.hasMore;
  while (hasMore && page <= 50) {
    const next = await fetchInvoiceList(page, pageSize);
    all.push(...next.items);
    hasMore = next.hasMore && next.items.length > 0;
    page += 1;
  }
  return all;
}

export async function fetchInvoice(id: string): Promise<LedgerInvoice> {
  const res = await fetch(`${API_BASE}/api/invoices/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
  });
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in on the PWA or re-issue Edit in PWA from Telegram.');
  }
  if (res.status === 404) throw new Error('Invoice not found or the magic link expired.');
  if (!res.ok) throw new Error(await readError(res, 'Could not load invoice data'));
  return coerceLedger(await res.json());
}

export async function fetchLedgerSuggestions(id: string): Promise<LedgerSuggestion[]> {
  const res = await fetch(`${API_BASE}/api/invoices/${encodeURIComponent(id)}/ledger-suggestions`, {
    headers: authHeaders(),
  });
  if (!res.ok) return [];
  const parsed = LedgerSuggestionListSchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data.suggestions : [];
}

export async function fetchIngestJob(jobId: string): Promise<IngestJobStatus> {
  const res = await fetch(`${API_BASE}/api/ingest/jobs/${encodeURIComponent(jobId)}`, {
    headers: authHeaders(),
  });
  const data: unknown = await res.json().catch(() => ({}));
  const rec = data as { error?: unknown };
  if (res.status === 403) throw new Error('This intake job belongs to another clerk.');
  if (res.status === 404) throw new Error('Intake job not found. Is the worker running?');
  if (!res.ok) {
    throw new Error(typeof rec.error === 'string' ? rec.error : 'Could not read intake trace');
  }
  return IngestJobStatusSchema.parse(data);
}

export async function fetchGatesDashboard(): Promise<GatesDashboard> {
  const res = await fetch(`${API_BASE}/api/gates`, { headers: authHeaders() });
  if (res.status === 403) {
    throw new Error('Gates dashboard is admin-only. Menu hiding is not authorization.');
  }
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error(await readError(res, 'Could not load gates dashboard'));
  return GatesDashboardSchema.parse(await res.json());
}

export async function fetchWorkstationHealth(): Promise<WorkstationHealth> {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) throw new Error('Health endpoint did not respond.');
  return WorkstationHealthSchema.parse(await res.json());
}

export async function fetchStacyStatus(): Promise<StacyStatus> {
  const res = await fetch(`${API_BASE}/api/stacy/status`, { headers: authHeaders() });
  if (res.status === 403) throw new Error('WhatsApp session status is admin-only.');
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error(await readError(res, 'Could not read Stacy status'));
  return StacyStatusSchema.parse(await res.json());
}

export async function fetchStacyQr(): Promise<StacyQr | null> {
  const res = await fetch(`${API_BASE}/api/stacy/qr`, { headers: authHeaders() });
  if (res.status === 404) return null;
  if (res.status === 403) throw new Error('WhatsApp QR is admin-only.');
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error(await readError(res, 'Could not read Stacy QR'));
  return StacyQrSchema.parse(await res.json());
}

export async function fetchTrainingUnverified(): Promise<TrainingUnverifiedRow[]> {
  const res = await fetch(`${API_BASE}/api/training/unverified`, { headers: authHeaders() });
  if (res.status === 403) throw new Error('Training review is admin-only.');
  if (res.status === 401) {
    clearSessionToken();
    throw new Error('Session expired. Sign in again.');
  }
  if (!res.ok) throw new Error(await readError(res, 'Could not load unverified training rows'));
  return TrainingUnverifiedListSchema.parse(await res.json());
}

export async function verifyTrainingRow(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/training/${encodeURIComponent(id)}/verify`, {
    method: 'POST',
    headers: authHeaders(),
  });
  const data: unknown = await res.json().catch(() => ({}));
  const rec = data as { error?: unknown };
  if (res.status === 403) {
    throw new Error(
      typeof rec.error === 'string'
        ? rec.error
        : 'Self-verification forbidden: verified_by must differ from edited_by.',
    );
  }
  if (!res.ok) {
    throw new Error(typeof rec.error === 'string' ? rec.error : 'Verify failed');
  }
  TrainingVerifyResultSchema.parse(data);
}

export type { GatesDashboard, IngestJobStatus, SessionMe, StacyQr, StacyStatus, TrainingUnverifiedRow, WorkstationHealth };
