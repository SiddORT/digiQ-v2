export type NotificationScope = 'super_admin' | 'clinic' | 'patient';
export type NotificationStatusFilter = 'all' | 'unread' | 'read';

export interface NotificationMetadata {
  clinicId?: string;
  clinicName?: string;
  clinicSlug?: string;
  clinicType?: string;
  branchId?: string;
  branchName?: string;
  branchCode?: string;
  doctorId?: string;
  doctorName?: string;
  specialization?: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  actorName?: string;
  city?: string;
  state?: string;
  phone?: string;
  bookingId?: string;
  tokenCode?: string;
  tokenNumber?: number;
  patientName?: string;
  patientPhone?: string;
  bookingDate?: string;
  slotStartTime?: string;
  slotEndTime?: string;
  slotLabel?: string;
  slotDisplay?: string;
  bookingSource?: string;
  bookingSourceLabel?: string;
  cancelledBy?: string;
  cancelReason?: string;
  ticketId?: string;
  ticketNumber?: string;
  categoryKey?: string;
  categoryLabel?: string;
  subject?: string;
  ticketStatus?: string;
  requesterType?: string;
  targetType?: string;
  summaryDate?: string;
  summaryDateDisplay?: string;
  failedCount?: number;
  sentCount?: number;
  linkTarget?: string;
  [key: string]: unknown;
}

export interface InAppNotificationItem {
  id: string;
  recipientScope: NotificationScope;
  clinicId: string | null;
  branchId: string | null;
  patientId?: string | null;
  eventType: string;
  title: string;
  message: string;
  metadata: NotificationMetadata;
  isRead: boolean;
  readAt: string | null;
  createdAt: string | null;
}

export interface NotificationListResponse {
  items: InAppNotificationItem[];
  total: number;
  totalAll: number;
  unreadCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const ADMIN_CSRF_COOKIE = 'digiq_csrf_token';
const CLINIC_CSRF_COOKIE = 'digiq_clinic_csrf_token';
const PATIENT_CSRF_COOKIE = 'digiq_patient_csrf_token';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function getBasePath(scope: NotificationScope): string {
  if (scope === 'super_admin') return `${import.meta.env.BASE_URL}api/admin/notifications`;
  if (scope === 'patient') return `${import.meta.env.BASE_URL}api/patient/notifications`;
  return `${import.meta.env.BASE_URL}api/clinic-portal/notifications`;
}

function getCsrfCookieName(scope: NotificationScope): string {
  if (scope === 'super_admin') return ADMIN_CSRF_COOKIE;
  if (scope === 'patient') return PATIENT_CSRF_COOKIE;
  return CLINIC_CSRF_COOKIE;
}

async function notificationFetch<T>(
  scope: NotificationScope,
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(getCsrfCookieName(scope));
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }
  const res = await fetch(`${getBasePath(scope)}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error || body?.detail?.error || 'Notification request failed.');
  }
  return body as T;
}

export function fetchNotifications(
  scope: NotificationScope,
  params: {
    status?: NotificationStatusFilter;
    eventType?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<NotificationListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.eventType && params.eventType !== 'all') qs.set('eventType', params.eventType);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return notificationFetch<NotificationListResponse>(scope, query ? `?${query}` : '');
}

export function fetchUnreadCount(scope: NotificationScope): Promise<{ unreadCount: number }> {
  return notificationFetch<{ unreadCount: number }>(scope, '/unread-count');
}

export function setNotificationReadState(
  scope: NotificationScope,
  id: string,
  isRead: boolean,
): Promise<{ notification: InAppNotificationItem; unreadCount: number }> {
  return notificationFetch<{ notification: InAppNotificationItem; unreadCount: number }>(
    scope,
    `/${encodeURIComponent(id)}/read`,
    {
      method: 'PATCH',
      body: JSON.stringify({ isRead }),
    },
  );
}

export function markAllNotificationsRead(
  scope: NotificationScope,
): Promise<{ updatedCount: number; unreadCount: number }> {
  return notificationFetch<{ updatedCount: number; unreadCount: number }>(
    scope,
    '/mark-all-read',
    { method: 'POST' },
  );
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Just now';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 45) return 'Just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function getEventLabel(eventType: string): string {
  switch (eventType) {
    case 'clinic_registered':
      return 'New Clinic';
    case 'clinic_status_changed':
      return 'Status Change';
    case 'clinic_branch_added':
      return 'New Branch';
    case 'clinic_doctor_added':
      return 'New Doctor';
    case 'appointment_booked_online':
      return 'Online / QR Booking';
    case 'appointment_booked_manual':
      return 'Manual Booking';
    case 'appointment_cancelled':
      return 'Cancellation';
    case 'opd_room_changed':
      return 'OPD Room Changed';
    case 'support_ticket_created':
      return 'New Ticket';
    case 'support_ticket_replied':
      return 'Ticket Reply';
    case 'support_ticket_resolved':
      return 'Ticket Resolved';
    case 'support_ticket_reopened':
      return 'Ticket Reopened';
    case 'daily_summary_failed':
      return 'Summary Delivery Failed';
    default:
      return 'Update';
  }
}

export function getEventTone(
  eventType: string,
): 'success' | 'info' | 'warning' | 'failure' | 'teal' | 'navy' {
  switch (eventType) {
    case 'clinic_registered':
    case 'support_ticket_resolved':
      return 'success';
    case 'clinic_status_changed':
    case 'support_ticket_reopened':
      return 'warning';
    case 'clinic_branch_added':
    case 'appointment_booked_manual':
    case 'opd_room_changed':
    case 'support_ticket_created':
      return 'info';
    case 'clinic_doctor_added':
    case 'appointment_booked_online':
    case 'support_ticket_replied':
      return 'teal';
    case 'appointment_cancelled':
    case 'daily_summary_failed':
      return 'failure';
    default:
      return 'navy';
  }
}

export type NotificationDateBucket = 'Today' | 'Yesterday' | 'Earlier';

export interface NotificationDateGroup {
  label: NotificationDateBucket;
  items: InAppNotificationItem[];
}

export function getNotificationDateBucket(
  iso: string | null | undefined,
  now: Date = new Date(),
): NotificationDateBucket {
  if (!iso) return 'Earlier';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const targetDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

  if (targetDay >= startOfToday) return 'Today';
  if (targetDay >= startOfYesterday) return 'Yesterday';
  return 'Earlier';
}

export function groupNotificationsByDate(
  items: InAppNotificationItem[],
  now: Date = new Date(),
): NotificationDateGroup[] {
  const buckets: Record<NotificationDateBucket, InAppNotificationItem[]> = {
    Today: [],
    Yesterday: [],
    Earlier: [],
  };

  for (const item of items) {
    const bucket = getNotificationDateBucket(item.createdAt, now);
    buckets[bucket].push(item);
  }

  const order: NotificationDateBucket[] = ['Today', 'Yesterday', 'Earlier'];
  return order
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

