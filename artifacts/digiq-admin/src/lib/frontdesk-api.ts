import {
  ClinicApiError,
  type ActiveOpdsResponse,
  type CheckInArrivalResponse,
  type ScanTokenQrPayload,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicPatientLookupResponse,
  type ClinicProfile,
  type ClinicQueueSession,
  type ClinicQueueToken,
  type ClinicSlotQueueResponse,
  type ClinicStats,
  type ManualTokenPayload,
  type QueueSessionActionPayload,
  type QueueSessionActionResponse,
  type QueueSessionOnlineBookingPayload,
  type QueueSessionOnlineBookingResponse,
  type QueueSessionRoomPayload,
  type RescheduleTokenPayload,
  type RescheduleTokenResponse,
  type TokenActionPayload,
  type DoctorAvailabilityCalendarResponse,
} from '@/lib/clinic-api';

const CLINIC_FRONTDESK_API = `${import.meta.env.BASE_URL}api/clinic-portal/front-desk`;
const FRONTDESK_AUTH_API = `${import.meta.env.BASE_URL}api/frontdesk-auth`;
const FRONTDESK_QUEUE_API = `${import.meta.env.BASE_URL}api/frontdesk-portal/queue`;

const CLINIC_CSRF_COOKIE = 'digiq_clinic_csrf_token';
const FRONTDESK_CSRF_COOKIE = 'digiq_frontdesk_csrf_token';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function requestJson<T>(
  url: string,
  csrfCookieName: string,
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(csrfCookieName);
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }

  const res = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ClinicApiError(
      data?.error || data?.detail?.error || `Request failed (${res.status})`,
      res.status,
      data?.code || data?.detail?.code,
      data,
    );
  }
  return data as T;
}

export interface FrontDeskAssignedDoctorBrief {
  id: string;
  salutation?: string | null;
  fullName: string;
  displayName: string;
  specialization: string;
  status: 'active' | 'inactive';
}

export interface FrontDeskUser {
  id: string;
  clinicId: string;
  branchId: string | null;
  branchName: string | null;
  displayName: string;
  username: string;
  status: 'active' | 'inactive';
  assignedDoctorIds: string[];
  assignedDoctors: FrontDeskAssignedDoctorBrief[];
  lastLoginAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface FrontDeskListResponse {
  users: FrontDeskUser[];
  loginPath: string;
  loginUrl: string;
}

export interface FrontDeskCreatePayload {
  displayName: string;
  username: string;
  password: string;
  doctorIds: string[];
  branchId?: string | null;
  status: 'active' | 'inactive';
}

export interface FrontDeskUpdatePayload {
  displayName?: string;
  username?: string;
  doctorIds?: string[];
  branchId?: string | null;
  updateBranch?: boolean;
  status?: 'active' | 'inactive';
}

export interface FrontDeskLoginResponse {
  user: FrontDeskUser;
  clinic: ClinicProfile;
  sessionScope: 'clinic' | 'branch';
  branch: ClinicBranch | null;
  assignedDoctorIds: string[];
  sessionId: string;
  csrfToken: string;
  message: string;
}

export interface FrontDeskMeResponse {
  user: FrontDeskUser;
  clinic: ClinicProfile;
  sessionScope: 'clinic' | 'branch';
  branch: ClinicBranch | null;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
  assignedDoctorIds: string[];
  shareUrl: string;
  stats: ClinicStats;
  currentSessionId: string;
  csrfToken: string;
  sessionExpiresAt: string | null;
}

export const clinicFrontDeskApi = {
  list: () => requestJson<FrontDeskListResponse>(CLINIC_FRONTDESK_API, CLINIC_CSRF_COOKIE),

  create: (payload: FrontDeskCreatePayload) =>
    requestJson<{ user: FrontDeskUser; message: string }>(
      CLINIC_FRONTDESK_API,
      CLINIC_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  update: (userId: string, payload: FrontDeskUpdatePayload) =>
    requestJson<{ user: FrontDeskUser; revokedSessionsCount: number; message: string }>(
      `${CLINIC_FRONTDESK_API}/${encodeURIComponent(userId)}`,
      CLINIC_CSRF_COOKIE,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  resetPassword: (userId: string, password: string) =>
    requestJson<{ user: FrontDeskUser; revokedSessionsCount: number; message: string }>(
      `${CLINIC_FRONTDESK_API}/${encodeURIComponent(userId)}/reset-password`,
      CLINIC_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify({ password }),
      },
    ),
};

export const frontDeskAuthApi = {
  login: (payload: { username: string; password: string; rememberMe?: boolean }) =>
    requestJson<FrontDeskLoginResponse>(`${FRONTDESK_AUTH_API}/login`, FRONTDESK_CSRF_COOKIE, {
      method: 'POST',
      body: JSON.stringify({
        username: payload.username,
        password: payload.password,
        rememberMe: Boolean(payload.rememberMe),
      }),
    }),

  me: () => requestJson<FrontDeskMeResponse>(`${FRONTDESK_AUTH_API}/me`, FRONTDESK_CSRF_COOKIE),

  logout: () =>
    requestJson<{ message: string; revokedSessionId: string }>(
      `${FRONTDESK_AUTH_API}/logout`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
      },
    ),
};

export const frontDeskQueueApi = {
  listActiveOpds: (params?: { date?: string; branchId?: string | null }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set('date', params.date);
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<ActiveOpdsResponse>(
      `${FRONTDESK_QUEUE_API}/active-opds${suffix}`,
      FRONTDESK_CSRF_COOKIE,
    );
  },

  getSlotQueue: (params: {
    doctorId: string;
    date?: string;
    slotId?: string | null;
    branchId?: string | null;
  }) => {
    const qs = new URLSearchParams();
    qs.set('doctorId', params.doctorId);
    if (params.date) qs.set('date', params.date);
    if (params.slotId) qs.set('slotId', params.slotId);
    if (params.branchId) qs.set('branchId', params.branchId);
    return requestJson<ClinicSlotQueueResponse>(
      `${FRONTDESK_QUEUE_API}/slot?${qs.toString()}`,
      FRONTDESK_CSRF_COOKIE,
    );
  },

  getDoctorAvailability: (
    params: {
      doctorId: string;
      branchId?: string | null;
      days?: number;
    },
    options?: { signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    qs.set('doctorId', params.doctorId);
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.days != null) qs.set('days', String(params.days));
    return requestJson<DoctorAvailabilityCalendarResponse>(
      `${FRONTDESK_QUEUE_API}/availability?${qs.toString()}`,
      FRONTDESK_CSRF_COOKIE,
      { signal: options?.signal },
    );
  },

  lookupQueuePatient: (phone: string, options?: { signal?: AbortSignal }) => {
    const qs = new URLSearchParams({ phone });
    return requestJson<ClinicPatientLookupResponse>(
      `${FRONTDESK_QUEUE_API}/patient-lookup?${qs.toString()}`,
      FRONTDESK_CSRF_COOKIE,
      { signal: options?.signal },
    );
  },

  createManualToken: (payload: ManualTokenPayload) =>
    requestJson<{ token: ClinicQueueToken; message: string }>(
      `${FRONTDESK_QUEUE_API}/tokens`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  scanTokenQr: (payload: ScanTokenQrPayload) =>
    requestJson<CheckInArrivalResponse>(`${FRONTDESK_QUEUE_API}/scan`, FRONTDESK_CSRF_COOKIE, {
      method: 'POST',
      body: JSON.stringify({ code: payload.code, branchId: payload.branchId || undefined }),
    }),

  performTokenAction: (bookingId: string, payload: TokenActionPayload) =>
    requestJson<{ token: ClinicQueueToken; message: string }>(
      `${FRONTDESK_QUEUE_API}/tokens/${encodeURIComponent(bookingId)}/action`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  rescheduleToken: (bookingId: string, payload: RescheduleTokenPayload) =>
    requestJson<RescheduleTokenResponse>(
      `${FRONTDESK_QUEUE_API}/tokens/${encodeURIComponent(bookingId)}/reschedule`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateQueueSessionStatus: (payload: QueueSessionActionPayload) =>
    requestJson<QueueSessionActionResponse>(
      `${FRONTDESK_QUEUE_API}/session/status`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateQueueSessionRoom: (payload: QueueSessionRoomPayload) =>
    requestJson<{
      session: ClinicQueueSession;
      updatedBookingsCount: number;
      notifiedPatientsCount?: number;
      notificationsQueued?: boolean;
      message: string;
    }>(`${FRONTDESK_QUEUE_API}/session/room`, FRONTDESK_CSRF_COOKIE, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateQueueSessionOnlineBooking: (payload: QueueSessionOnlineBookingPayload) =>
    requestJson<QueueSessionOnlineBookingResponse>(
      `${FRONTDESK_QUEUE_API}/session/online-booking`,
      FRONTDESK_CSRF_COOKIE,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
};
