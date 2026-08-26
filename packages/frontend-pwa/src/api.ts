export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:3000';

const TOKEN_KEY = 'gwen.jwt';

export function getSessionToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setSessionToken(token: string): void {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearSessionToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getSessionToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export type SessionRole = 'admin' | 'clerk';

export function sessionRole(): SessionRole | null {
  const token = getSessionToken();
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1] ?? '')) as { role?: string };
    if (payload.role === 'admin' || payload.role === 'clerk') return payload.role;
  } catch {
    return null;
  }
  return null;
}

export function mediaUrl(imagePath: string): string {
  const name = imagePath.split(/[\\/]/).pop() ?? '';
  return `${API_BASE}/media/${encodeURIComponent(name)}`;
}
