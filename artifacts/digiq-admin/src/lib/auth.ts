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
  data?: { error?: string; code?: string; lockedUntil?: string | null; retryAfterSeconds?: number | null } | null;
  message?: string;
}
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
