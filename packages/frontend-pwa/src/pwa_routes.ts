/** Canonical PWA surfaces. Do not invent an eleventh page. */

export type PwaRouteMeta = {
  path: string;
  label: string;
  title: string;
  adminOnly: boolean;
  inMenu: boolean;
};

export const PWA_ROUTES: readonly PwaRouteMeta[] = [
  {
    path: '/',
    label: 'Ledger Records',
    title: 'Ledger Records — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/scan',
    label: 'Ingest & Trace',
    title: 'Ingest & Trace — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/analytics',
    label: 'Analytics',
    title: 'Financial Analytics — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/compose',
    label: 'Compose',
    title: 'Content Composition — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/chat',
    label: 'Chat',
    title: 'Supervisor Chat — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/grounding',
    label: 'Grounding',
    title: 'Grounded Knowledge — Gwen ERP',
    adminOnly: false,
    inMenu: true,
  },
  {
    path: '/invoices/:id',
    label: 'Invoice Editor',
    title: 'Invoice Editor — Gwen ERP',
    adminOnly: false,
    inMenu: false,
  },
  {
    path: '/policies',
    label: 'Policies',
    title: 'Contact Policies — Gwen ERP',
    adminOnly: true,
    inMenu: true,
  },
  {
    path: '/training-review',
    label: 'Training',
    title: 'Training Review — Gwen ERP',
    adminOnly: true,
    inMenu: true,
  },
  {
    path: '/gates',
    label: 'Gates',
    title: 'Quality Gates — Gwen ERP',
    adminOnly: true,
    inMenu: true,
  },
] as const;

export const PWA_PATHS = {
  ledger: '/',
  scan: '/scan',
  analytics: '/analytics',
  compose: '/compose',
  chat: '/chat',
  grounding: '/grounding',
  invoice: '/invoices/:id',
  policies: '/policies',
  trainingReview: '/training-review',
  gates: '/gates',
} as const;

export const ADMIN_ONLY_PATHS = PWA_ROUTES.filter((route) => route.adminOnly).map((route) => route.path);

const INVOICE_EDITOR = PWA_ROUTES.find((route) => route.path === '/invoices/:id')!;
const LEDGER = PWA_ROUTES.find((route) => route.path === '/')!;

export function selectedMenuKey(pathname: string): string {
  if (pathname.startsWith('/invoices/')) return PWA_PATHS.ledger;
  if (pathname.startsWith(PWA_PATHS.scan)) return PWA_PATHS.scan;
  if (pathname.startsWith(PWA_PATHS.analytics)) return PWA_PATHS.analytics;
  if (pathname.startsWith(PWA_PATHS.compose)) return PWA_PATHS.compose;
  if (pathname.startsWith(PWA_PATHS.chat)) return PWA_PATHS.chat;
  if (pathname.startsWith(PWA_PATHS.grounding)) return PWA_PATHS.grounding;
  if (pathname.startsWith(PWA_PATHS.policies)) return PWA_PATHS.policies;
  if (pathname.startsWith(PWA_PATHS.trainingReview)) return PWA_PATHS.trainingReview;
  if (pathname.startsWith(PWA_PATHS.gates)) return PWA_PATHS.gates;
  return PWA_PATHS.ledger;
}

export function isAdminRoute(pathname: string): boolean {
  return ADMIN_ONLY_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

export function getRouteTitle(pathname: string): string {
  if (/^\/invoices\/[^/]+/.test(pathname)) return INVOICE_EDITOR.title;
  const exact = PWA_ROUTES.find((route) => route.path === pathname);
  if (exact) return exact.title;
  const viaMenu = PWA_ROUTES.find((route) => route.path === selectedMenuKey(pathname));
  return viaMenu?.title ?? LEDGER.title;
}

export function withoutSearchParam(search: string, key: string): string {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  params.delete(key);
  const next = params.toString();
  return next ? `?${next}` : '';
}

/**
 * Drop a query key from the address bar without reloading.
 * Magic-link JWTs must not linger in history after they are stored.
 */
export function stripSearchParam(paramName: string): void {
  if (typeof window === 'undefined') return;
  try {
    const href = window.location?.href;
    if (!href || typeof window.history?.replaceState !== 'function') return;
    const url = new URL(href);
    if (!url.searchParams.has(paramName)) return;
    url.searchParams.delete(paramName);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* jsdom / missing Location */
  }
}
