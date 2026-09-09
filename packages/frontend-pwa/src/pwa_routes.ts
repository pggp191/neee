/** Canonical PWA paths. Do not invent a tenth surface here. */
export const PWA_PATHS = {
  ledger: '/',
  scan: '/scan',
  analytics: '/analytics',
  compose: '/compose',
  chat: '/chat',
  grounding: '/grounding',
  policies: '/policies',
  trainingReview: '/training-review',
  gates: '/gates',
} as const;

export const ADMIN_ONLY_PATHS = [
  PWA_PATHS.policies,
  PWA_PATHS.trainingReview,
  PWA_PATHS.gates,
] as const;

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

/** Drop a query key after the value is stored (magic-link JWT must not linger in the URL). */
export function stripSearchParam(search: string, key: string): string {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  params.delete(key);
  const next = params.toString();
  return next ? `?${next}` : '';
}

export function pageTitle(pathname: string): string {
  if (pathname.startsWith('/invoices/')) return 'Gwen Control — Invoice';
  const titles: Record<string, string> = {
    [PWA_PATHS.ledger]: 'Gwen Control — Ledger',
    [PWA_PATHS.scan]: 'Gwen Control — Ingest',
    [PWA_PATHS.analytics]: 'Gwen Control — Analytics',
    [PWA_PATHS.compose]: 'Gwen Control — Compose',
    [PWA_PATHS.chat]: 'Gwen Control — Chat',
    [PWA_PATHS.grounding]: 'Gwen Control — Grounding',
    [PWA_PATHS.policies]: 'Gwen Control — Policies',
    [PWA_PATHS.trainingReview]: 'Gwen Control — Training',
    [PWA_PATHS.gates]: 'Gwen Control — Gates',
  };
  return titles[selectedMenuKey(pathname)] ?? 'Gwen Control';
}
