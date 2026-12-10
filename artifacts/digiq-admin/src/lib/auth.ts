import { format, formatDistanceToNow } from 'date-fns';

type Handler = () => void;
let unauthorizedHandler: Handler | null = null;
export function setUnauthorizedHandler(h: Handler | null) {
  unauthorizedHandler = h;
}
export function triggerUnauthorized() {
  unauthorizedHandler?.();
}

export interface ApiErrorLike {
  status?: number;
  data?: {
    error?: string;
    code?: string;
    lockedUntil?: string | null;
    retryAfterSeconds?: number | null;
    overlaps?: unknown[];
    conflict?: Record<string, unknown>;
  } | null;
  message?: string;
}
export interface AdminApiError extends Error {
  status?: number;
  data?: {
    error?: string;
    code?: string;
    lockedUntil?: string | null;
    retryAfterSeconds?: number | null;
    overlaps?: unknown[];
    conflict?: Record<string, unknown>;
  } | null;
}

export const NETWORK_ERROR_MESSAGE =
  'Unable to reach the server. Please check your connection and try again.';

export function asApiError(e: unknown): ApiErrorLike {
  return (e ?? {}) as ApiErrorLike;
}
export function isUnauthorized(e: unknown) {
  return asApiError(e).status === 401;
}
export function errorMessage(e: unknown, fallback = 'Something went wrong. Please try again.') {
  const err = asApiError(e);
  return err.data?.error || err.message || fallback;
}

export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function buildAdminApiError(
  status: number,
  body: Record<string, unknown> | null,
  fallback: string,
): AdminApiError {
  const detail =
    body && typeof body.detail === 'object' && body.detail !== null
      ? (body.detail as Record<string, unknown>)
      : null;
  const parsedError =
    (typeof body?.error === 'string' && body.error) ||
    (typeof detail?.error === 'string' && detail.error) ||
    (typeof body?.detail === 'string' && body.detail) ||
    fallback;
  const parsedCode =
    (typeof body?.code === 'string' && body.code) ||
    (typeof detail?.code === 'string' && detail.code) ||
    undefined;
  const lockedUntil =
    typeof body?.lockedUntil === 'string' || body?.lockedUntil === null
      ? (body.lockedUntil as string | null)
      : undefined;
  const retryAfterSeconds =
    typeof body?.retryAfterSeconds === 'number' || body?.retryAfterSeconds === null
      ? (body.retryAfterSeconds as number | null)
      : undefined;
  const overlaps = Array.isArray(body?.overlaps)
    ? body.overlaps
    : Array.isArray(detail?.overlaps)
      ? detail.overlaps
      : undefined;
  const conflict =
    body && typeof body.conflict === 'object' && body.conflict !== null
      ? (body.conflict as Record<string, unknown>)
      : detail && typeof detail.conflict === 'object' && detail.conflict !== null
        ? (detail.conflict as Record<string, unknown>)
        : undefined;

  const err = new Error(parsedError) as AdminApiError;
  err.status = status;
  err.data = {
    error: parsedError,
    ...(parsedCode ? { code: parsedCode } : {}),
    ...(lockedUntil !== undefined ? { lockedUntil } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    ...(overlaps !== undefined ? { overlaps } : {}),
    ...(conflict !== undefined ? { conflict } : {}),
  };
  return err;
}

export async function adminFetchJson<T>(
  url: string,
  init: RequestInit = {},
  fallbackError = 'Something went wrong. Please try again.',
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const needsCsrf = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  const headers = new Headers(init.headers);
  if (needsCsrf && !headers.has('X-CSRF-Token')) {
    const csrf = readCsrfCookie();
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }
  if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...init,
      headers,
    });
  } catch {
    throw new Error(NETWORK_ERROR_MESSAGE);
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    throw buildAdminApiError(res.status, body, fallbackError);
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(fallbackError);
  }
}

export function fmtDateTime(v?: string | null) {
  if (!v) return '—';
  try { return format(new Date(v), 'dd MMM yyyy, HH:mm'); } catch { return v; }
}
export function fmtRelative(v?: string | null) {
  if (!v) return '—';
  try { return formatDistanceToNow(new Date(v), { addSuffix: true }); } catch { return v; }
}
export function initials(name?: string) {
  if (!name) return 'SA';
  return name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}
export function humanize(action: string) {
  return action.replace(/[_.]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
